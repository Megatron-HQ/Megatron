import type {
  ConfigSetting,
  PermissionRuleRow,
  SettingDefinition,
  SettingDisplay,
  SettingNote,
  SettingsScope,
  SettingUnknownReason
} from '../../../shared/config-inspector'
import type { ProjectFolder } from '../../../shared/ipc'
import { normalizeProjectPath } from '../../../shared/project-path'
import type { WorkspaceProject } from '../../../shared/project-workspace'
import type { ReadStatus } from '../../../shared/resource'

export type ConfigPanel = 'settings' | 'permissions' | 'hooks' | 'instructions'

export const SCOPE_LABELS: Record<SettingsScope, string> = {
  user: 'User',
  project: 'Project',
  local: 'Local'
}

export const SOURCE_STATUS: Record<ReadStatus, string> = {
  read: 'Read',
  missing: 'No file',
  'needs-access': 'Needs access',
  unreadable: 'Can’t be read',
  invalid: 'Not valid JSON',
  'over-limit': 'Too large to read'
}

export const UNKNOWN_REASONS: Record<SettingUnknownReason, string> = {
  'unlisted-key':
    'Megatron doesn’t know this setting. It may be newer than this version of Megatron, or misspelled.',
  'unread-source': 'A settings file that could change this couldn’t be read.',
  'unexpected-value': 'The value isn’t the kind Claude Code expects here.',
  'depends-on-model': 'Effort is set in more than one place, so it depends on the model in use.',
  'undocumented-merge':
    'More than one file sets this, and Claude Code doesn’t document how they combine.'
}

export const SETTING_NOTES: Record<SettingNote, string> = {
  'ignored-in-scope': 'Claude Code doesn’t read this setting from this file.',
  'ignored-value': 'Claude Code doesn’t accept this value from this file.',
  'waits-for-trust': 'Applies only after you trust the folder in Claude Code.'
}

const isIgnored = ({ notes }: SettingDefinition): boolean =>
  notes.includes('ignored-in-scope') || notes.includes('ignored-value')

export function displayText(display: SettingDisplay): string {
  switch (display.kind) {
    case 'value':
      return display.text || 'Empty'
    case 'list':
      return display.items.join(', ') || 'Empty list'
    case 'names':
      return display.names.join(', ') || 'Empty'
    case 'withheld':
      return 'Set, value hidden'
  }
}

function deciding({ result, definitions }: ConfigSetting): SettingDefinition[] {
  if (result.state !== 'in-effect') return []
  return definitions.filter((definition) => result.from.includes(definition.path))
}

// Null when no value can be claimed.
export function effectiveValue(setting: ConfigSetting): SettingDisplay | null {
  const displays = deciding(setting).map((definition) => definition.display)
  if (displays.length <= 1) return displays[0] ?? null
  if (displays.every((display) => display.kind === 'list'))
    return {
      kind: 'list',
      items: [...new Set(displays.flatMap((display) => display.items))],
      redacted: displays.some((display) => display.redacted)
    }
  if (displays.every((display) => display.kind === 'names'))
    return { kind: 'names', names: [...new Set(displays.flatMap((display) => display.names))] }
  return { kind: 'withheld' }
}

export interface SettingSummary {
  text: string
  source: string
  // False for a phrase of Megatron's own rather than a value from a file.
  isValue: boolean
}

export function settingSummary(setting: ConfigSetting): SettingSummary {
  const value = effectiveValue(setting)
  const from = value === null ? setting.definitions : deciding(setting)
  return {
    text:
      value !== null
        ? displayText(value)
        : setting.result.state === 'ignored'
          ? 'No effect'
          : 'Unknown',
    source: [...new Set(from.map(({ scope }) => SCOPE_LABELS[scope]))].join(' + '),
    isValue: value !== null && value.kind !== 'withheld'
  }
}

export type DefinitionState = 'in-effect' | 'overridden' | 'ignored' | 'undecided'

export function definitionState(
  { result }: ConfigSetting,
  definition: SettingDefinition
): DefinitionState {
  if (isIgnored(definition)) return 'ignored'
  if (result.state !== 'in-effect') return 'undecided'
  return result.from.includes(definition.path) ? 'in-effect' : 'overridden'
}

export type Comparison = 'same' | 'different' | 'different-file' | 'not-set' | 'unknown'

// `own` is the same setting with no project, undefined when the user's file doesn't set it.
export function compareWithOwn(
  project: ConfigSetting,
  own: ConfigSetting | undefined,
  // False when the user's file couldn't be read, so a missing setting proves nothing.
  isOwnComplete = true
): Comparison {
  if (own === undefined) return isOwnComplete ? 'not-set' : 'unknown'
  const [a, b] = [effectiveValue(project), effectiveValue(own)]
  if (a === null || b === null) return 'unknown'
  const isWithheld = a.kind === 'withheld' || b.kind === 'withheld'
  if (!isWithheld && JSON.stringify(a) !== JSON.stringify(b)) return 'different'
  if (!hidesPart(a) && !hidesPart(b)) return 'same'
  // What isn't shown can't be compared, so only a value from the same files is the same.
  const [from, ownFrom] = [project, own].map((setting) => deciding(setting).map(({ path }) => path))
  return from.join('\n') === ownFrom.join('\n') ? 'same' : 'different-file'
}

const hidesPart = (display: SettingDisplay): boolean =>
  display.kind === 'withheld' || display.kind === 'names' || display.redacted

export function permissionTag({ notes, overlaps }: PermissionRuleRow): string | null {
  if (notes.includes('unrecognized')) return 'Not recognized'
  if (overlaps.some(({ extent }) => extent === 'overruled')) return 'Overruled'
  if (notes.includes('allows-every-command')) return 'Allows every command'
  if (overlaps.length > 0) return 'Partly overruled'
  if (notes.includes('not-compared')) return 'Not compared'
  return notes.includes('waits-for-trust') ? 'Once trusted' : null
}

// The project whose settings show: the chosen one while Megatron still lists it.
export function offeredProject(
  chosen: string | null,
  projects: readonly ProjectFolder[]
): string | null {
  if (chosen === null) return null
  const key = normalizeProjectPath(chosen)
  return projects.find(({ path }) => normalizeProjectPath(path) === key)?.path ?? null
}

// The page of the project a folder belongs to, also for one of its worktrees.
export function projectIdAt(
  path: string,
  projects: readonly Pick<WorkspaceProject, 'id' | 'path' | 'worktrees'>[]
): string | undefined {
  const key = normalizeProjectPath(path)
  return projects.find((project) =>
    [project, ...project.worktrees].some((place) => normalizeProjectPath(place.path) === key)
  )?.id
}
