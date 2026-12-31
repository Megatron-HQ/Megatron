import { describe, expect, it } from 'vitest'
import type { HookRow, HookSource } from '../../../shared/hook-inspector'
import {
  groupByEvent,
  hookTag,
  offeredSource,
  sourceKinds,
  sourceName,
  targetText,
  unreadLabel
} from './hooks-view'

const settings = (scope: 'user' | 'project' | 'local'): HookSource => ({
  kind: 'settings',
  scope,
  path: `/${scope}.json`
})
const PLUGIN: HookSource = { kind: 'plugin', plugin: 'demo@team', path: '/p/hooks.json' }
const SKILL: HookSource = { kind: 'skill', skill: 'guard', plugin: null, path: '/s/SKILL.md' }
const AGENT: HookSource = { kind: 'agent', agent: 'review', path: '/a/review.md' }
const row = (over: Partial<HookRow> = {}): HookRow => ({
  event: 'Stop',
  matcher: null,
  condition: null,
  target: { type: 'command', program: 'check', script: null, hidesMore: false },
  timeoutSeconds: null,
  runsInBackground: false,
  source: settings('user'),
  state: 'active',
  script: null,
  problems: [],
  ...over
})

it('groups by event in the order Claude Code reaches them, unknown events last', () => {
  const groups = groupByEvent([
    row({ event: 'BrandNew' }),
    row({ event: 'Stop' }),
    row({ event: 'PreToolUse' }),
    row({ event: 'Stop', source: PLUGIN }),
    row({ event: 'SessionStart' })
  ])
  expect(groups.map(({ event, hooks }) => [event, hooks.length])).toEqual([
    ['SessionStart', 1],
    ['PreToolUse', 1],
    ['Stop', 2],
    ['BrandNew', 1]
  ])
})

it('offers only the sources that are there, and falls back to all of them', () => {
  const hooks = [row({ source: AGENT }), row({ source: SKILL }), row(), row({ source: PLUGIN })]
  expect(sourceKinds(hooks)).toEqual(['user', 'plugin', 'skill', 'agent'])
  expect(sourceKinds([row(), row()])).toEqual(['user'])
  expect(offeredSource('plugin', hooks)).toBe('plugin')
  expect(offeredSource('local', hooks)).toBe('all')
})

it('names where a hook comes from', () => {
  expect(sourceName(settings('local'))).toBe('Local')
  expect(sourceName(PLUGIN)).toBe('demo')
  expect(sourceName(SKILL)).toBe('guard')
  expect(sourceName(AGENT)).toBe('review')
})

it('says JSON only of a file that holds it', () => {
  expect(unreadLabel({ source: AGENT, status: 'invalid' })).toBe('Not written correctly')
  expect(unreadLabel({ source: PLUGIN, status: 'invalid' })).toBe('Not valid JSON')
  expect(unreadLabel({ source: SKILL, status: 'over-limit' })).toBe('Too large to read')
})

it('says what a hook runs, and that more is hidden', () => {
  expect(targetText(row().target)).toBe('check')
  expect(targetText({ type: 'command', program: 'node', script: 'a.mjs', hidesMore: true })).toBe(
    'node a.mjs …'
  )
  expect(targetText({ type: 'command', program: 'a.sh', script: 'a.sh', hidesMore: false })).toBe(
    'a.sh'
  )
  expect(targetText({ type: 'http', origin: null, headers: [] })).toBe('An address it builds')
  expect(targetText({ type: 'http', origin: 'https://a.b', headers: [] })).toBe('https://a.b')
  expect(targetText({ type: 'mcp_tool', server: 's', tool: 't' })).toBe('s: t')
  expect(targetText({ type: 'mcp_tool', server: '', tool: 't' })).toBe('t')
  expect(targetText({ type: 'prompt', model: null })).toBe('A prompt')
  expect(targetText({ type: 'agent', model: 'haiku' })).toBe('An agent (haiku)')
  expect(targetText({ type: 'unknown', name: null })).toBe('Unknown')
})

describe('hookTag', () => {
  const problem = (code: HookRow['problems'][0]['code']): HookRow['problems'][0] => ({
    code,
    field: null
  })
  it('shows the most useful one: off, then a mistake, then a note', () => {
    expect(hookTag(row())).toBeNull()
    expect(hookTag(row({ state: 'plugin-off', problems: [problem('malformed')] }))).toEqual({
      text: 'Plugin off',
      isProblem: false
    })
    expect(
      hookTag(row({ state: 'unknown', problems: [problem('once-ignored'), problem('malformed')] }))
    ).toEqual({ text: 'Incorrect', isProblem: true })
    expect(hookTag(row({ state: 'after-skill', problems: [problem('matcher-ignored')] }))).toEqual({
      text: 'Matcher ignored',
      isProblem: false
    })
    expect(hookTag(row({ state: 'after-skill' }))?.text).toBe('With its skill')
    expect(hookTag(row({ state: 'with-agent' }))?.text).toBe('With its agent')
  })
})
