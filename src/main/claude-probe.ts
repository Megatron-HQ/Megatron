import { resolveClaudeCommand } from './claude-cli'
import { CLAUDE_NOT_FOUND_MESSAGE, runClaude } from './claude-process'

const VERSION_TIMEOUT_MS = 10_000
const TIMED_OUT = 'The version check timed out'
// The npm package holds a native program now; older ones hold a script that Node runs.
const NPM_PACKAGE = /[\\/]node_modules[\\/]@anthropic-ai[\\/]/

export interface ClaudeCliFacts {
  // held: the Claude Code folder is missing or switching, so no CLI may run (claudeFolder.cliRefusal).
  status: 'found' | 'not_found' | 'held' | 'timed_out' | 'failed'
  install: 'native' | 'npm' | null
  version: string | null
}

export async function probeClaudeCli({
  workingDirectory,
  held
}: {
  workingDirectory: string
  held: boolean
}): Promise<ClaudeCliFacts> {
  if (held) return { status: 'held', install: null, version: null }
  const command = resolveClaudeCommand(workingDirectory)
  if (command === null) return { status: 'not_found', install: null, version: null }
  const install =
    command.prefixArguments.length > 0 || NPM_PACKAGE.test(command.executable) ? 'npm' : 'native'
  const run = await runClaude(['--version'], {
    cwd: workingDirectory,
    timeoutMs: VERSION_TIMEOUT_MS,
    timeoutMessage: TIMED_OUT
  })
  if (run.ok)
    return { status: 'found', install, version: /^\d+\.\d+\.\d+/.exec(run.stdout)?.[0] ?? null }
  const status =
    run.error === CLAUDE_NOT_FOUND_MESSAGE
      ? 'not_found'
      : run.error === TIMED_OUT
        ? 'timed_out'
        : 'failed'
  return { status, install, version: null }
}
