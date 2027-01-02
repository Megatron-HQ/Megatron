import type { AppSection, SettingsPane } from './ipc'
import type { ResourceRef, ResourceScope } from './resource'

export type HealthSeverity = 'error' | 'warning' | 'info'

// Stored ids only, so a finding still opens after an index rebuild (docs/health.md).
export type HealthTarget =
  | { kind: 'resource'; ref: ResourceRef }
  | { kind: 'section'; section: AppSection }
  | { kind: 'settings'; pane: SettingsPane }
  // The Hooks panel in Configuration. Null project: the user's own settings.
  | { kind: 'hooks'; project: string | null }

export type HealthSourceName = 'skills' | 'agents' | 'plugins' | 'mcp' | 'hooks' | 'unused-skills'
// partial: read, but something in it could not be. not-checked: nothing can be said from it.
export type HealthSourceState = 'checked' | 'partial' | 'not-checked'
export interface HealthSource {
  name: HealthSourceName
  state: HealthSourceState
  checkedAt: string | null
}

export interface HealthDismissal {
  until: string | null // null: acknowledged until its facts change
}

export interface HealthFinding {
  id: string
  ruleId: string
  severity: HealthSeverity
  resource: ResourceRef | null // null: about several resources, or none
  resourceName: string | null
  scope: ResourceScope
  // Every project it was seen in. `scope` names only the first, and one finding can be about a
  // plugin that several projects have. Empty for what is the user's own.
  projectPaths: string[]
  title: string
  // What was seen, one entry per fact, at most MAX_HEALTH_DETAILS.
  details: string[]
  moreDetails: number
  recommendation: string
  observedAt: string | null
  coverage: HealthSourceState
  target: HealthTarget
  dismissal: HealthDismissal | null
}

// What the latest scans couldn't read, so that one project can say whether its lists are complete.
// Folders Megatron has no access to, and deleted ones, are the project's own state instead.
export interface HealthGaps {
  // Something was missed that can't be named, so it could be anything.
  everywhere: boolean
  files: string[]
  folders: string[]
}

export interface HealthReport {
  findings: HealthFinding[]
  omittedFindings: number
  sources: HealthSource[]
  gaps: HealthGaps
  // The same for the checks that find problems, so that no finding isn't taken for no problem.
  problemGaps: HealthGaps
  // When /context was last measured this launch; null is "not measured", never a problem.
  contextMeasuredAt: string | null
}

export const MAX_HEALTH_DETAILS = 20
export const HEALTH_SNOOZE_DAYS = [1, 7, 30] as const
export type HealthSnoozeDays = (typeof HEALTH_SNOOZE_DAYS)[number]
export const HEALTH_FINDING_ID = /^[a-z0-9-]{1,64}:[0-9a-f]{16}$/
