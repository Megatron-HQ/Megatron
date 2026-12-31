import { describe, expect, it } from 'vitest'
import { HOOK_EVENTS, parseHooks, type ParsedHook } from './hook-rules'

const command = { type: 'command', command: 'check' }
const parse = (hooks: unknown, isSkill = false): ParsedHook[] => parseHooks(hooks, isSkill)
const one = (event: string, handler: unknown, matcher?: unknown, isSkill = false): ParsedHook => {
  const [hook, ...rest] = parse({ [event]: [{ matcher, hooks: [handler] }] }, isSkill)
  expect(rest).toEqual([])
  return hook
}
const codes = (hook: ParsedHook): string[] => hook.problems.map(({ code }) => code)

describe('parseHooks', () => {
  it('reads every handler of every group, in order', () => {
    const hooks = parse({
      PreToolUse: [
        { matcher: 'Bash', hooks: [command, { type: 'prompt', prompt: 'Is it safe?' }] },
        { hooks: [command] }
      ],
      Stop: [{ hooks: [command] }]
    })
    expect(hooks.map(({ event, matcher, target }) => [event, matcher, target.type])).toEqual([
      ['PreToolUse', 'Bash', 'command'],
      ['PreToolUse', 'Bash', 'prompt'],
      ['PreToolUse', null, 'command'],
      ['Stop', null, 'command']
    ])
    expect(hooks.flatMap(codes)).toEqual([])
  })

  it('shows what each type runs, and no prompt, input, address path or header value', () => {
    expect(
      one('PreToolUse', {
        type: 'http',
        url: 'https://user:SENTINEL@hooks.example.com:8443/SENTINEL?key=SENTINEL',
        headers: { Authorization: 'Bearer SENTINEL' }
      }).target
    ).toEqual({
      type: 'http',
      origin: 'https://hooks.example.com:8443',
      headers: ['Authorization']
    })
    expect(one('PreToolUse', { type: 'http', url: 'https://${HOST}/x' }).target).toMatchObject({
      origin: null
    })
    expect(
      one('PostToolUse', {
        type: 'mcp_tool',
        server: 'scan',
        tool: 'run',
        input: { a: 'SENTINEL' }
      }).target
    ).toEqual({ type: 'mcp_tool', server: 'scan', tool: 'run' })
    expect(one('Stop', { type: 'agent', prompt: 'SENTINEL', model: 'haiku' }).target).toEqual({
      type: 'agent',
      model: 'haiku'
    })
  })

  it('keeps the timeout, background and condition fields', () => {
    expect(
      one('PreToolUse', { ...command, timeout: 30, async: true, if: 'Bash(git *)' })
    ).toMatchObject({ timeoutSeconds: 30, runsInBackground: true, condition: 'Bash(git *)' })
    expect(one('PreToolUse', { ...command, asyncRewake: true }).runsInBackground).toBe(true)
    // Interrupt hooks never run in the background, and only commands can.
    expect(one('Interrupt', { ...command, async: true }).runsInBackground).toBe(false)
    expect(one('Stop', { type: 'prompt', prompt: 'x', async: true }).runsInBackground).toBe(false)
    expect(one('Stop', { ...command, timeout: 'soon' }).timeoutSeconds).toBeNull()
  })

  it.each([
    [{ type: 'command' }, 'command'],
    [{ type: 'command', command: '  ' }, 'command'],
    [{ type: 'http' }, 'url'],
    [{ type: 'mcp_tool', tool: 'x' }, 'server'],
    [{ type: 'mcp_tool', server: 'x' }, 'tool'],
    [{ type: 'prompt' }, 'prompt'],
    [{ type: 'agent' }, 'prompt'],
    [{ command: 'check' }, 'type']
  ])('reports the field missing from %j', (handler, field) => {
    expect(one('Stop', handler).problems).toEqual([{ code: 'missing-field', field }])
  })

  it('does not call a type or event it has never heard of broken', () => {
    expect(codes(one('Stop', { type: 'wasm', module: 'x' }))).toEqual(['unknown-type'])
    expect(codes(one('BrandNewEvent', command, 'x('))).toEqual(['unknown-event'])
    expect(HOOK_EVENTS.size).toBe(35)
  })

  it('checks a matcher the way Claude Code reads it', () => {
    for (const matcher of ['*', '', 'Edit|Write', 'Edit, Write', 'mcp__.*', '^Bash$'])
      expect(codes(one('PreToolUse', command, matcher))).toEqual([])
    expect(codes(one('PreToolUse', command, 'mcp__(.*'))).toEqual(['invalid-matcher'])
    expect(codes(one('PreToolUse', command, 42))).toEqual(['invalid-matcher'])
    expect(one('PreToolUse', command, '*').matcher).toBeNull()
    expect(one('PreToolUse', command, '').matcher).toBeNull()
  })

  it('reports a matcher on an event that ignores it', () => {
    expect(codes(one('Stop', command, 'Bash'))).toEqual(['matcher-ignored'])
    expect(codes(one('Stop', command, 'mcp__('))).toEqual(['matcher-ignored'])
    expect(codes(one('Stop', command, '*'))).toEqual([])
  })

  it('reports a condition on an event where the hook then never runs', () => {
    expect(codes(one('Stop', { ...command, if: 'Bash(git *)' }))).toEqual(['if-never-runs'])
    expect(codes(one('PreSkillShellCommand', { ...command, if: 'Bash(git *)' }))).toEqual([])
    expect(codes(one('BrandNewEvent', { ...command, if: 'Bash' }))).toEqual(['unknown-event'])
    // Its shape may be new as well.
    expect(codes(one('BrandNewEvent', { type: 'command' }))).toEqual(['unknown-event'])
    expect(parse({ BrandNewEvent: { some: 'object' } }).map(codes)).toEqual([['unknown-event']])
    // Nothing for the inspector to add a problem from.
    expect(one('BrandNewEvent', { ...command, command: 'bash /x/gone.sh' })).toMatchObject({
      scriptPath: null,
      identity: null
    })
  })

  it('reports once only where it has no effect', () => {
    expect(codes(one('Stop', { ...command, once: true }))).toEqual(['once-ignored'])
    expect(codes(one('Stop', { ...command, once: false }))).toEqual([])
    expect(codes(one('Stop', { ...command, once: true }, undefined, true))).toEqual([])
  })

  it('shows a group or handler of the wrong shape as malformed', () => {
    for (const groups of ['text', { hooks: [] }, [null], [{ hooks: 'x' }], [{ matcher: 'Bash' }]])
      expect(parse({ PreToolUse: groups }).map(codes)).toEqual([['malformed']])
    expect(codes(one('PreToolUse', 'echo hi'))).toEqual(['malformed'])
    expect(parse({ PreToolUse: [] })).toEqual([])
  })

  it('hides a credential in a matcher, condition or name', () => {
    const token = 'sk-ant-SENTINELSENTINELSENTINEL'
    const text = JSON.stringify(
      [
        one('PreToolUse', { ...command, if: `Bash(x --token ${token})` }, token),
        one(token, { type: token }),
        one('Stop', { type: 'mcp_tool', server: token, tool: token })
      ].map((hook) => ({ ...hook, identity: null, scriptPath: null }))
    )
    expect(text).not.toContain('SENTINEL')
  })

  it('reads an input nested too deep to compare', () => {
    const input = JSON.parse('['.repeat(100_000) + ']'.repeat(100_000))
    expect(
      one('PostToolUse', { type: 'mcp_tool', server: 'a', tool: 'b', input }).identity
    ).toBeNull()
  })

  it('gives two handlers one identity only when Claude Code would run them once', () => {
    const base = one('PreToolUse', command, 'Bash').identity
    expect(one('PreToolUse', { command: 'check', type: 'command' }, 'Bash').identity).toBe(base)
    expect(one('PreToolUse', command, 'Edit').identity).not.toBe(base)
    expect(one('PostToolUse', command, 'Bash').identity).not.toBe(base)
    expect(one('PreToolUse', { ...command, timeout: 5 }, 'Bash').identity).not.toBe(base)
  })
})
