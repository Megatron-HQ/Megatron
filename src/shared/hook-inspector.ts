import type { InspectionRefusal, SettingsScope } from './config-inspector'
import type { ReadStatus } from './resource'

export type HookType = 'command' | 'http' | 'mcp_tool' | 'prompt' | 'agent'

// What a hook runs, with everything that could hold a credential left out.
export type HookTarget =
  // hidesMore: the command has arguments or further commands that aren't shown.
  | { type: 'command'; program: string; script: string | null; hidesMore: boolean }
  // A null origin is an address that can't be read or is built from a variable.
  | { type: 'http'; origin: string | null; headers: string[] }
  | { type: 'mcp_tool'; server: string; tool: string }
  | { type: 'prompt' | 'agent'; model: string | null }
  | { type: 'unknown'; name: string | null }

export type HookProblemCode =
  | 'malformed'
  | 'missing-field'
  | 'invalid-matcher'
  | 'if-never-runs'
  | 'script-missing'
  | 'unknown-event'
  | 'unknown-type'
  | 'matcher-ignored'
  | 'once-ignored'
  | 'runs-once-with-copy'

export interface HookProblem {
  code: HookProblemCode
  // The field a missing-field problem is about.
  field: string | null
}

export const HOOK_PROBLEM_SEVERITY: Record<HookProblemCode, 'error' | 'warning' | 'info'> = {
  malformed: 'error',
  'missing-field': 'error',
  'invalid-matcher': 'error',
  'if-never-runs': 'warning',
  'script-missing': 'warning',
  'unknown-event': 'info',
  'unknown-type': 'info',
  'matcher-ignored': 'info',
  'once-ignored': 'info',
  'runs-once-with-copy': 'info'
}

export type HookSource =
  | { kind: 'settings'; scope: SettingsScope; path: string }
  | { kind: 'plugin'; plugin: string; path: string }
  // plugin is null for a global or project skill.
  | { kind: 'skill'; skill: string; plugin: string | null; path: string }
  // Never a plugin's agent: Claude Code ignores the hooks in one.
  | { kind: 'agent'; agent: string; path: string }

// Whether Claude Code would run the hook when its event happens.
export type HookState =
  | 'active'
  // Registered only once its skill has been used in the session.
  | 'after-skill'
  // Registered only while its agent runs.
  | 'with-agent'
  | 'hooks-off'
  | 'plugin-off'
  | 'skill-off'
  // An HTTP allowlist or a file that couldn't be read decides it.
  | 'unknown'

export const SWITCHED_OFF: readonly HookState[] = ['hooks-off', 'plugin-off', 'skill-off']

export type HookScript = 'found' | 'missing' | 'not-checked'

export interface HookRow {
  event: string
  // Null matches everything.
  matcher: string | null
  // The `if` field, a permission rule.
  condition: string | null
  target: HookTarget
  // Null is Claude Code's default.
  timeoutSeconds: number | null
  runsInBackground: boolean
  source: HookSource
  state: HookState
  // Null when the hook runs no script.
  script: HookScript | null
  problems: HookProblem[]
}

export interface HookSourceRead {
  source: HookSource
  status: ReadStatus
  // Whether hooks in it would run. Nothing is missed by a file that is switched off.
  state: HookState
}

export interface HooksReport {
  projectPath: string | null
  hooks: HookRow[]
  // Files that couldn't be read, and may hold hooks not listed here. A `missing` one is named by
  // a plugin that doesn't have it.
  unread: HookSourceRead[]
  // The file whose disableAllHooks turns every hook here off, or null.
  turnedOffBy: string | null
  // False when a file that isn't switched off or a count kept this report from being the whole answer.
  complete: boolean
}

export type HooksInspection =
  { ok: true; report: HooksReport } | { ok: false; reason: InspectionRefusal }

export function describeHookProblem({ code, field }: HookProblem): string {
  switch (code) {
    case 'malformed':
      return 'This isn’t written the way Claude Code expects.'
    case 'missing-field':
      return `The “${field}” field is missing.`
    case 'invalid-matcher':
      return 'The matcher isn’t a valid pattern.'
    case 'if-never-runs':
      return 'This event doesn’t support “if”, so the hook never runs.'
    case 'script-missing':
      return 'The script isn’t where the command points.'
    case 'unknown-event':
      return 'Megatron doesn’t know this event. It may be newer than this version of Megatron, or misspelled.'
    case 'unknown-type':
      return 'Megatron doesn’t know this type of hook. It may be newer than this version of Megatron, or misspelled.'
    case 'matcher-ignored':
      return 'This event ignores matchers, so the hook runs every time.'
    case 'once-ignored':
      return '“once” only works in a skill, so the hook runs every time.'
    case 'runs-once-with-copy':
      return 'Another settings file has the same hook. Claude Code runs it once.'
  }
}
