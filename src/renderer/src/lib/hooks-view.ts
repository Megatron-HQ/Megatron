import {
  HOOK_PROBLEM_SEVERITY,
  SWITCHED_OFF,
  type HookProblemCode,
  type HookRow,
  type HookSource,
  type HookSourceRead,
  type HookState,
  type HookTarget
} from '../../../shared/hook-inspector'
import type { SettingsScope } from '../../../shared/config-inspector'
import { SCOPE_LABELS, SOURCE_STATUS } from './config-view'

// The order a session reaches them, as Claude Code's hooks reference lists them.
const EVENT_ORDER = `
  SessionStart Setup InstructionsLoaded UserPromptSubmit UserPromptExpansion PreSkillShellCommand
  MessageDisplay PreToolUse PermissionRequest PostToolUse PostToolUseFailure PostToolBatch
  PermissionDenied Notification SubagentStart SubagentStop TaskCreated TaskCompleted Stop
  StopFailure Interrupt TeammateIdle ConfigChange CwdChanged DirectoryAdded FileChanged
  WorktreeCreate WorktreeRemove PreCompact PostCompact PreModelSwitch PostModelSwitch SessionEnd
  Elicitation ElicitationResult`
  .trim()
  .split(/\s+/)

const eventRank = (event: string): number => {
  const rank = EVENT_ORDER.indexOf(event)
  return rank === -1 ? EVENT_ORDER.length : rank
}

export interface HookGroup {
  event: string
  hooks: HookRow[]
}

export function groupByEvent(hooks: readonly HookRow[]): HookGroup[] {
  const groups = new Map<string, HookRow[]>()
  for (const hook of hooks) groups.set(hook.event, [...(groups.get(hook.event) ?? []), hook])
  return [...groups]
    .map(([event, rows]) => ({ event, hooks: rows }))
    .sort((a, b) => eventRank(a.event) - eventRank(b.event) || a.event.localeCompare(b.event))
}

export type HookSourceKind = SettingsScope | 'plugin' | 'skill' | 'agent'
export type HookSourceFilter = 'all' | HookSourceKind

const SOURCE_KINDS: readonly HookSourceKind[] = [
  'local',
  'project',
  'user',
  'plugin',
  'skill',
  'agent'
]
export const SOURCE_FILTER_LABELS: Record<HookSourceFilter, string> = {
  all: 'All',
  ...SCOPE_LABELS,
  plugin: 'Plugins',
  skill: 'Skills',
  agent: 'Agents'
}

const sourceKind = (source: HookSource): HookSourceKind =>
  source.kind === 'settings' ? source.scope : source.kind

export function sourceKinds(hooks: readonly HookRow[]): HookSourceKind[] {
  const present = new Set(hooks.map(({ source }) => sourceKind(source)))
  return SOURCE_KINDS.filter((kind) => present.has(kind))
}

// The chosen source while it still has hooks.
export function offeredSource(
  chosen: HookSourceFilter,
  hooks: readonly HookRow[]
): HookSourceFilter {
  return chosen !== 'all' && sourceKinds(hooks).includes(chosen) ? chosen : 'all'
}

export const fromSource = (hooks: readonly HookRow[], filter: HookSourceFilter): HookRow[] =>
  hooks.filter(({ source }) => filter === 'all' || sourceKind(source) === filter)

export function sourceName(source: HookSource): string {
  switch (source.kind) {
    case 'settings':
      return SCOPE_LABELS[source.scope]
    case 'plugin':
      return source.plugin.slice(0, source.plugin.lastIndexOf('@'))
    case 'skill':
      return source.skill
    case 'agent':
      return source.agent
  }
}

const FRONTMATTER_KINDS: readonly HookSource['kind'][] = ['skill', 'agent']

export function unreadLabel({ source, status }: Pick<HookSourceRead, 'source' | 'status'>): string {
  return status === 'invalid' && FRONTMATTER_KINDS.includes(source.kind)
    ? 'Not written correctly'
    : SOURCE_STATUS[status]
}

export function targetText(target: HookTarget): string {
  switch (target.type) {
    case 'command': {
      const script = target.script === target.program ? null : target.script
      return [target.program, script, target.hidesMore ? '…' : null].filter(Boolean).join(' ')
    }
    case 'http':
      return target.origin ?? 'An address it builds'
    case 'mcp_tool':
      return [target.server, target.tool].filter(Boolean).join(': ') || 'Unknown'
    case 'prompt':
    case 'agent': {
      const name = target.type === 'prompt' ? 'A prompt' : 'An agent'
      return target.model === null ? name : `${name} (${target.model})`
    }
    case 'unknown':
      return target.name ?? 'Unknown'
  }
}

// False for a phrase of Megatron's own rather than text from a file.
export const isTargetFromFile = (target: HookTarget): boolean =>
  target.type === 'command' ||
  target.type === 'mcp_tool' ||
  (target.type === 'http' && target.origin !== null)

const STATE_TAGS: Record<HookState, string | null> = {
  active: null,
  'after-skill': 'With its skill',
  'with-agent': 'With its agent',
  'hooks-off': 'Off',
  'plugin-off': 'Plugin off',
  'skill-off': 'Skill off',
  unknown: 'Can’t tell'
}
export const STATE_REASONS: Record<HookState, string | null> = {
  active: null,
  'after-skill': 'Runs only after its skill has been used in the session.',
  'with-agent': 'Runs only while its agent is working.',
  'hooks-off': 'Doesn’t run, because hooks are turned off here.',
  'plugin-off': 'Doesn’t run, because its plugin is turned off here.',
  'skill-off': 'Doesn’t run, because its skill is turned off here.',
  unknown:
    'Megatron can’t tell whether this runs: a file couldn’t be read, or web hooks are limited.'
}
const PROBLEM_TAGS: Record<HookProblemCode, string> = {
  malformed: 'Incorrect',
  'missing-field': 'Incorrect',
  'invalid-matcher': 'Incorrect',
  'if-never-runs': 'Never runs',
  'script-missing': 'Script missing',
  'unknown-event': 'Not recognized',
  'unknown-type': 'Not recognized',
  'matcher-ignored': 'Matcher ignored',
  'once-ignored': '“once” ignored',
  'runs-once-with-copy': 'Repeated'
}
const SEVERITIES = ['error', 'warning', 'info'] as const

export interface HookTag {
  text: string
  isProblem: boolean
}

export function hookTag({ state, problems }: HookRow): HookTag | null {
  const stateTag = STATE_TAGS[state]
  const asState = stateTag === null ? null : { text: stateTag, isProblem: false }
  if (SWITCHED_OFF.includes(state)) return asState
  for (const severity of SEVERITIES) {
    const found = problems.find(({ code }) => HOOK_PROBLEM_SEVERITY[code] === severity)
    if (found) return { text: PROBLEM_TAGS[found.code], isProblem: severity !== 'info' }
  }
  return asState
}
