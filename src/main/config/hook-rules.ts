import type { HookProblem, HookProblemCode, HookRow, HookTarget } from '../../shared/hook-inspector'
import { isRecord } from '../ingest/claude-settings'
import { describeCommand } from './hook-command'
import { redactRule, redactText, safeName } from './redact'

// Claude Code's hook rules, from its hooks reference (2026-12-30), not from observing it.
// Update the lists and this date together.

type MatcherSupport = 'matches' | 'ignores'

const EVENTS_WITH_MATCHER = `
  SessionStart Setup InstructionsLoaded UserPromptExpansion PreSkillShellCommand PreToolUse
  PermissionRequest PostToolUse PostToolUseFailure PermissionDenied Notification SubagentStart
  SubagentStop StopFailure Interrupt ConfigChange DirectoryAdded FileChanged PreCompact PostCompact
  PreModelSwitch PostModelSwitch SessionEnd Elicitation ElicitationResult`
const EVENTS_WITHOUT_MATCHER = `
  UserPromptSubmit MessageDisplay PostToolBatch TaskCreated TaskCompleted Stop TeammateIdle
  CwdChanged WorktreeCreate WorktreeRemove`
const eventNames = (text: string): string[] => text.trim().split(/\s+/)
export const HOOK_EVENTS: ReadonlyMap<string, MatcherSupport> = new Map([
  ...eventNames(EVENTS_WITH_MATCHER).map((name) => [name, 'matches'] as const),
  ...eventNames(EVENTS_WITHOUT_MATCHER).map((name) => [name, 'ignores'] as const)
])
// Elsewhere a hook with an `if` field doesn't run at all.
const EVENTS_READING_IF: ReadonlySet<string> = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
  'PreSkillShellCommand'
])
const REQUIRED_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ['command', ['command']],
  ['http', ['url']],
  ['mcp_tool', ['server', 'tool']],
  ['prompt', ['prompt']],
  ['agent', ['prompt']]
])
// A matcher of only these characters is a list of names; any other is a regular expression.
const NAME_LIST = /^[\w\-\s,|]*$/
const NARROW_NAME_LIST = /^[\w|]*$/
const NARROW_LIST_EVENTS: ReadonlySet<string> = new Set(['FileChanged', 'StopFailure'])

export type ParsedHook = Omit<HookRow, 'source' | 'state' | 'script'> & {
  // Main-process only: they hold the command as written, credentials included.
  // Null when it can't be compared.
  identity: string | null
  scriptPath: string | null
}

const problem = (code: HookProblemCode, field: string | null = null): HookProblem => ({
  code,
  field
})
const textOf = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null

function originOf(url: string): string | null {
  if (/[${}]/.test(url)) return null
  try {
    const { origin } = new URL(url)
    return origin === 'null' ? null : redactText(origin).text.replace(/\/…$/, '')
  } catch {
    return null
  }
}

function targetOf(handler: Record<string, unknown>): HookTarget {
  const { type } = handler
  switch (type) {
    case 'command': {
      const { program, script, hidesMore } = describeCommand(
        textOf(handler.command) ?? '',
        handler.args
      )
      return { type, program, script, hidesMore }
    }
    case 'http':
      return {
        type,
        origin: originOf(textOf(handler.url) ?? ''),
        headers: isRecord(handler.headers) ? Object.keys(handler.headers).map(safeName) : []
      }
    case 'mcp_tool':
      return {
        type,
        server: safeName(textOf(handler.server) ?? ''),
        tool: safeName(textOf(handler.tool) ?? '')
      }
    case 'prompt':
    case 'agent': {
      const model = textOf(handler.model)
      return { type, model: model === null ? null : safeName(model) }
    }
    default:
      return { type: 'unknown', name: typeof type === 'string' ? safeName(type) : null }
  }
}

function matcherProblem(event: string, matcher: unknown): HookProblem | null {
  if (matcher === undefined || matcher === '*' || matcher === '') return null
  if (HOOK_EVENTS.get(event) === 'ignores') return problem('matcher-ignored')
  if (typeof matcher !== 'string') return problem('invalid-matcher')
  if ((NARROW_LIST_EVENTS.has(event) ? NARROW_NAME_LIST : NAME_LIST).test(matcher)) return null
  try {
    new RegExp(matcher)
    return null
  } catch {
    return problem('invalid-matcher')
  }
}

function handlerProblems(
  event: string,
  handler: Record<string, unknown>,
  isSkill: boolean
): HookProblem[] {
  const required = typeof handler.type === 'string' ? REQUIRED_FIELDS.get(handler.type) : undefined
  const problems: HookProblem[] = []
  if (textOf(handler.type) === null) problems.push(problem('missing-field', 'type'))
  else if (required === undefined) problems.push(problem('unknown-type'))
  for (const field of required ?? [])
    if (textOf(handler[field]) === null) problems.push(problem('missing-field', field))
  if (handler.if !== undefined && !EVENTS_READING_IF.has(event))
    problems.push(problem('if-never-runs'))
  if (handler.once === true && !isSkill) problems.push(problem('once-ignored'))
  return problems
}

// JSON.parse accepts deeper nesting than sorting or JSON.stringify can walk.
function identityOf(
  event: string,
  matcher: string | null,
  fields: Record<string, unknown>
): string | null {
  try {
    const names = Object.keys(fields).sort()
    return JSON.stringify([event, matcher, names.map((name) => [name, fields[name]])])
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
}

function parseHandler(
  event: string,
  matcher: unknown,
  handler: unknown,
  isSkill: boolean
): ParsedHook {
  const matcherText = typeof matcher === 'string' && matcher !== '*' ? textOf(matcher) : null
  const fields = isRecord(handler) ? handler : {}
  const isCommand = fields.type === 'command'
  const condition = textOf(fields.if)
  const isKnownEvent = HOOK_EVENTS.has(event)
  const found = matcherProblem(event, matcher)
  return {
    event: safeName(event),
    matcher: matcherText === null ? null : redactText(matcherText).text,
    condition: condition === null ? null : redactRule(condition).text,
    target: targetOf(fields),
    timeoutSeconds:
      typeof fields.timeout === 'number' && Number.isFinite(fields.timeout) ? fields.timeout : null,
    runsInBackground:
      isCommand && event !== 'Interrupt' && (fields.async === true || fields.asyncRewake === true),
    // Nothing else is judged about an event that may be newer than this list, here or by the
    // inspector, which needs an identity and a script path to add a problem.
    problems: !isKnownEvent
      ? [problem('unknown-event')]
      : isRecord(handler)
        ? [...(found === null ? [] : [found]), ...handlerProblems(event, handler, isSkill)]
        : [problem('malformed')],
    identity: isKnownEvent ? identityOf(event, matcherText, fields) : null,
    scriptPath:
      isKnownEvent && isCommand
        ? describeCommand(textOf(fields.command) ?? '', fields.args).scriptPath
        : null
  }
}

// Reads the map of events that settings, a plugin's hooks file and skill frontmatter all share.
export function parseHooks(events: unknown, isSkill: boolean): ParsedHook[] {
  if (!isRecord(events)) return []
  return Object.entries(events).flatMap(([event, groups]) => {
    if (!Array.isArray(groups)) return [parseHandler(event, undefined, null, isSkill)]
    return groups.flatMap((group) =>
      isRecord(group) && Array.isArray(group.hooks)
        ? group.hooks.map((handler) => parseHandler(event, group.matcher, handler, isSkill))
        : [parseHandler(event, undefined, null, isSkill)]
    )
  })
}
