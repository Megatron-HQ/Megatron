import type { ReadStatus } from './resource'

// What the settings inspector tells the window (docs/data-model.md, Settings inspector). Every
// text here has been through src/main/config/redact.ts.

export type SettingsScope = 'user' | 'project' | 'local'

export interface SettingsSource {
  scope: SettingsScope
  path: string
  status: ReadStatus
}

export type SettingDisplay =
  | { kind: 'value'; text: string; redacted: boolean }
  | { kind: 'list'; items: string[]; redacted: boolean }
  | { kind: 'names'; names: string[] }
  // Set, but its content may hold a credential or a command, so it stays in the main process.
  | { kind: 'withheld' }

export type SettingNote =
  // Claude Code doesn't read this key, or this value of it, from a file of this scope.
  | 'ignored-in-scope'
  | 'ignored-value'
  // Applies only once the folder is trusted in Claude Code.
  | 'waits-for-trust'

export interface SettingDefinition {
  path: string
  scope: SettingsScope
  display: SettingDisplay
  notes: SettingNote[]
}

export type SettingUnknownReason =
  // Not in Megatron's list of settings: a newer Claude Code, a typo, or a plugin's own key.
  | 'unlisted-key'
  // A file that could change the answer couldn't be read.
  | 'unread-source'
  | 'unexpected-value'
  // `effortLevel` and `modelSettings` together: Claude Code decides them for each model.
  | 'depends-on-model'
  // Set in several files, and Claude Code doesn't document how they combine.
  | 'undocumented-merge'

export type SettingResult =
  // Files whose value is in effect, highest precedence first. Several when they combine.
  | { state: 'in-effect'; from: string[] }
  | { state: 'ignored' }
  | { state: 'unknown'; reason: SettingUnknownReason }

export interface ConfigSetting {
  // Dotted for a nested setting, and `env.NAME` for one environment variable.
  key: string
  result: SettingResult
  // Highest precedence first.
  definitions: SettingDefinition[]
}

export type PermissionList = 'deny' | 'ask' | 'allow'

export type PermissionNote =
  | 'waits-for-trust'
  // An allow rule that names a shell tool with no command.
  | 'allows-every-command'
  // Not `Tool` or `Tool(content)`; Claude Code skips it.
  | 'unrecognized'
  // The files hold too many or too long rules to compare this one with every earlier rule.
  | 'not-compared'

export interface PermissionOverlap {
  list: PermissionList
  path: string
  rule: string
  // `overruled`: the other rule matches everything this one does. `possible`: some of it.
  extent: 'overruled' | 'possible'
}

export interface PermissionRuleRow {
  list: PermissionList
  rule: string
  redacted: boolean
  path: string
  scope: SettingsScope
  notes: PermissionNote[]
  // Rules checked before this one that match the same calls: 20 at most, those that overrule first.
  overlaps: PermissionOverlap[]
}

export interface ConfigReport {
  // Null for the user's own settings, with no project.
  projectPath: string | null
  // Highest precedence first.
  sources: SettingsSource[]
  // A main checkout that may hold local settings and isn't granted.
  ungrantedRoot: string | null
  // False when a file could not be read or held too much, so this report may miss something.
  complete: boolean
  settings: ConfigSetting[]
  // In the order Claude Code checks them: deny, ask, allow.
  permissions: PermissionRuleRow[]
}

// `unavailable`: Megatron can't find the Claude Code folder, so the user's own files are unknown.
export type InspectionRefusal = 'needs-access' | 'missing' | 'unavailable'
export type ConfigInspection =
  { ok: true; report: ConfigReport } | { ok: false; reason: InspectionRefusal }

// Names what to copy, never the text itself: main looks it up, already redacted.
export type ConfigCopyTarget =
  | { kind: 'setting'; key: string; path: string }
  | { kind: 'rule'; list: PermissionList; rule: string; path: string }
