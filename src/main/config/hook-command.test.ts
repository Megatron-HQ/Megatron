import { describe, expect, it } from 'vitest'
import { describeCommand } from './hook-command'

const TOKEN = 'sk-ant-SENTINELSENTINELSENTINEL'
const shown = (command: string, args?: unknown): unknown => {
  const { program, script, hidesMore } = describeCommand(command, args)
  return [program, script, hidesMore]
}

describe('describeCommand', () => {
  it.each([
    ['prettier', ['prettier', null, false]],
    ['npx prettier --write .', ['npx', null, true]],
    ['/usr/local/bin/check.sh', ['check.sh', 'check.sh', false]],
    ['python3 -u ~/.claude/hooks/guard.py', ['python3', 'guard.py', true]],
    ['"$CLAUDE_PROJECT_DIR"/.claude/hooks/style.sh', ['style.sh', 'style.sh', false]],
    ['node "C:\\Users\\me\\my hooks\\notify.mjs"', ['node', 'notify.mjs', false]],
    ['LEVEL=2 bash scripts/run.sh fast', ['bash', 'run.sh', true]],
    ['npm test && git push', ['npm', null, true]]
  ])('names the program and script of %s', (command, expected) => {
    expect(shown(command)).toEqual(expected)
  })

  it('reads args as separate words, with no shell', () => {
    expect(shown('/opt/my tools/node', ['my hooks/a.js', '--fast'])).toEqual(['node', 'a.js', true])
    expect(JSON.stringify(shown('sh', ['-c', 'echo hunter2; a.sh']))).not.toContain('hunter2')
    expect(shown('echo hunter2', [])).toEqual(['…', null, true])
    expect(shown('node', [])).toEqual(['node', null, false])
    expect(shown('node', 'not a list')).toEqual(['node', null, false])
  })

  it.each([
    `curl -H "Authorization: Bearer ${TOKEN}" https://example.com/x.sh`,
    `API_TOKEN=${TOKEN} deploy`,
    `deploy --token ${TOKEN}.sh`,
    'deploy --password hunter2.sh',
    `${TOKEN}`,
    `bash -c "echo ${TOKEN}"`,
    'PASSWORD=hunter2',
    'bash -c "echo hunter2; run.sh"',
    'bash -c "KEY=hunter2 ./run.sh"',
    'env KEY=hunter2.sh deploy',
    'deploy;KEY=hunter2',
    '"echo hunter2" x'
  ])('never shows the credential in %s', (command) => {
    const text = JSON.stringify(shown(command))
    expect(text).not.toContain('SENTINEL')
    expect(text).not.toContain('hunter2')
  })

  it('keeps the whole script path for the check only', () => {
    expect(describeCommand('bash "${CLAUDE_PLUGIN_ROOT}/hooks/a.sh"', undefined).scriptPath).toBe(
      '${CLAUDE_PLUGIN_ROOT}/hooks/a.sh'
    )
    expect(describeCommand('prettier', undefined).scriptPath).toBeNull()
  })

  it('reads a very long command quickly', () => {
    const started = performance.now()
    for (const part of ['"', "'", 'a ', '"\\', 'a.sh ', '='])
      describeCommand(part.repeat(100_000), undefined)
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})
