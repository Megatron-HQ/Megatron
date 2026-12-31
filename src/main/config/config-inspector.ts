import { join } from 'path'
import type {
  ConfigCopyTarget,
  ConfigInspection,
  ConfigReport,
  ConfigSetting,
  PermissionList,
  SettingDefinition,
  SettingDisplay,
  SettingNote,
  SettingResult,
  SettingsScope,
  SettingsSource
} from '../../shared/config-inspector'
import { normalizeProjectPath } from '../../shared/project-path'
import type { ReadStatus } from '../../shared/resource'
import { isRecord, readJson } from '../ingest/claude-settings'
import { locateLocalSettings } from '../ingest/local-settings'
import { readStatusOf } from '../ingest/read-status'
import { allowedStatSync, claudeConfig, isPathAllowed } from '../permissions'
import { permissionRows, type PermissionInput } from './permission-rules'
import { redactText, safeName } from './redact'
import {
  COMBINED_OBJECTS,
  ENTRY_RULES,
  envNote,
  SETTING_GROUPS,
  settingRule,
  type SettingRule
} from './settings-catalog'

// Reads the settings files on request and answers which value is in effect and where it came from
// (docs/data-model.md, Settings inspector). Nothing is stored, changed or run.

const MAX_SETTINGS_BYTES = 1024 * 1024
const MAX_ROWS = 2_000
const PERMISSION_LISTS: readonly PermissionList[] = ['deny', 'ask', 'allow']

export interface SourceContent extends SettingsSource {
  settings: Record<string, unknown>
}

interface Definition extends SettingDefinition {
  value: unknown
}

interface CollectedSetting {
  key: string
  // Null for a key the catalog doesn't list.
  rule: SettingRule | null
  definitions: Definition[]
  misshapen: boolean
}

// Also reads a plugin's hooks file, which has the same shape and limits.
export function readSettingsObject(path: string): {
  status: ReadStatus
  settings: Record<string, unknown>
} {
  if ((allowedStatSync(path)?.size ?? 0) > MAX_SETTINGS_BYTES)
    return { status: 'over-limit', settings: {} }
  const read = readJson(path)
  const status = readStatusOf(path, read)
  if (status !== 'read') return { status, settings: {} }
  return isRecord(read.value)
    ? { status, settings: read.value }
    : { status: 'invalid', settings: {} }
}

function readSource(scope: SettingsScope, path: string): SourceContent {
  return { scope, path, ...readSettingsObject(path) }
}

// Highest precedence first.
export function readSources(
  projectPath: string | null,
  userSettingsPath: string
): { sources: SourceContent[]; ungrantedRoot: string | null } {
  const user = readSource('user', userSettingsPath)
  if (projectPath === null) return { sources: [user], ungrantedRoot: null }

  const { paths, ungrantedRoot } = locateLocalSettings(projectPath)
  const ungranted: SourceContent[] =
    ungrantedRoot === null
      ? []
      : [
          {
            scope: 'local',
            path: join(ungrantedRoot, '.claude', 'settings.local.json'),
            status: 'needs-access',
            settings: {}
          }
        ]
  const shared = join(projectPath, '.claude', 'settings.json')
  // In the home folder the project's shared file is the user's own.
  const isUserFile = normalizeProjectPath(shared) === normalizeProjectPath(userSettingsPath)
  return {
    sources: [
      ...ungranted,
      ...paths.map((path) => readSource('local', path)).reverse(),
      ...(isUserFile ? [] : [readSource('project', shared)]),
      user
    ],
    ungrantedRoot
  }
}

function displayOf(value: unknown, withheld: boolean): SettingDisplay {
  if (withheld) return { kind: 'withheld' }
  if (typeof value === 'boolean' || typeof value === 'number')
    return { kind: 'value', text: String(value), redacted: false }
  if (typeof value === 'string') return { kind: 'value', ...redactText(value) }
  if (isRecord(value)) return { kind: 'names', names: Object.keys(value).map(safeName) }
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    const items = value.map(redactText)
    return {
      kind: 'list',
      items: items.map((item) => item.text),
      redacted: items.some((item) => item.redacted)
    }
  }
  return { kind: 'withheld' }
}

function notesFor(
  group: string,
  name: string,
  value: unknown,
  scope: SettingsScope,
  rule: SettingRule
): SettingNote[] {
  const env = group === 'env' ? envNote(name, value, scope) : null
  if (env !== null) return [env]
  if (rule.ignoredIn.includes(scope)) return ['ignored-in-scope']
  if (scope !== 'user' && rule.ignoredFromRepository.includes(value)) return ['ignored-value']
  return rule.waitsForTrust && scope === 'project' ? ['waits-for-trust'] : []
}

function collect(sources: SourceContent[]): CollectedSetting[] {
  // Keyed by the path of names, since a name can hold a dot itself.
  const collected = new Map<string, CollectedSetting>()

  const add = (
    source: SourceContent,
    names: string[],
    value: unknown,
    rule: SettingRule | null,
    misshapen = false
  ): void => {
    const id = JSON.stringify(names)
    const row = collected.get(id) ?? {
      key: names.map(safeName).join('.'),
      rule,
      definitions: [],
      misshapen: false
    }
    row.misshapen ||= misshapen
    row.definitions.push({
      path: source.path,
      scope: source.scope,
      value,
      display: displayOf(value, misshapen || rule === null || rule.withheld),
      notes: rule ? notesFor(names[0], names.at(-1) ?? '', value, source.scope, rule) : []
    })
    collected.set(id, row)
  }

  const visit = (
    source: SourceContent,
    parents: string[],
    settings: Record<string, unknown>
  ): void => {
    for (const [name, value] of Object.entries(settings)) {
      const names = [...parents, name]
      const key = names.join('.')
      if (key === '$schema') continue
      if (parents[0] === 'permissions' && PERMISSION_LISTS.some((list) => list === name)) continue
      const entryRule = ENTRY_RULES.get(key)
      if (entryRule !== undefined || SETTING_GROUPS.has(key)) {
        if (!isRecord(value)) add(source, names, value, entryRule ?? settingRule(key), true)
        else if (entryRule === undefined) visit(source, names, value)
        else
          for (const [entry, entryValue] of Object.entries(value))
            add(source, [...names, entry], entryValue, entryRule)
        continue
      }
      const rule = settingRule(key)
      const isShaped = COMBINED_OBJECTS.has(key) ? isRecord(value) : Array.isArray(value)
      add(source, names, value, rule, rule?.merge.kind === 'combine' && !isShaped)
    }
  }

  for (const source of sources) visit(source, [], source.settings)
  return [...collected.values()]
}

const isIgnored = (definition: Definition): boolean =>
  definition.notes.some((note) => note === 'ignored-in-scope' || note === 'ignored-value')

function resolve(
  { rule, definitions, misshapen }: CollectedSetting,
  sources: SourceContent[],
  isPerModel: boolean
): SettingResult {
  if (misshapen) return { state: 'unknown', reason: 'unexpected-value' }
  if (rule === null) return { state: 'unknown', reason: 'unlisted-key' }
  const applied = definitions.filter((definition) => !isIgnored(definition))
  const unread = sources.filter(
    (source) =>
      source.status !== 'read' &&
      source.status !== 'missing' &&
      !rule.ignoredIn.includes(source.scope)
  )
  const inEffect = (...from: Definition[]): SettingResult => ({
    state: 'in-effect',
    from: from.map((definition) => definition.path)
  })
  const unknownWhen = (isUnknown: boolean, result: SettingResult): SettingResult =>
    isUnknown ? { state: 'unknown', reason: 'unread-source' } : result

  if (applied.length === 0) return unknownWhen(unread.length > 0, { state: 'ignored' })
  const [highest] = applied
  const isBelowUnread = (definition: Definition): boolean => {
    const rank = sources.findIndex((source) => source.path === definition.path)
    return unread.some((source) => sources.indexOf(source) < rank)
  }

  switch (rule.merge.kind) {
    case 'highest':
      return unknownWhen(isBelowUnread(highest), inEffect(highest))
    case 'combine':
      return unknownWhen(unread.length > 0, inEffect(...applied))
    case 'strictest': {
      const { order } = rule.merge
      const ranks = applied.map((definition) => order.indexOf(definition.value))
      if (ranks.includes(-1)) return { state: 'unknown', reason: 'unexpected-value' }
      const best = Math.min(...ranks)
      return unknownWhen(unread.length > 0 && best > 0, inEffect(applied[ranks.indexOf(best)]))
    }
    case 'user-false-wins': {
      const refusal = applied.find(({ scope, value }) => scope === 'user' && value === false)
      if (refusal) return inEffect(refusal)
      return unknownWhen(unread.length > 0, inEffect(highest))
    }
    case 'per-model':
      if (isPerModel) return { state: 'unknown', reason: 'depends-on-model' }
      return unknownWhen(unread.length > 0, inEffect(highest))
    case 'undocumented':
      if (applied.length > 1) return { state: 'unknown', reason: 'undocumented-merge' }
      return unknownWhen(unread.length > 0, inEffect(highest))
  }
}

function permissionInputs(sources: SourceContent[]): PermissionInput[] {
  return sources.flatMap(({ path, scope, settings }) => {
    const permissions = settings.permissions
    if (!isRecord(permissions)) return []
    return PERMISSION_LISTS.flatMap((list) => {
      const rules = permissions[list]
      if (rules === undefined) return []
      // A list of the wrong shape still shows, as one rule nobody can read.
      return (Array.isArray(rules) ? rules : [null]).map((value) => ({ list, value, path, scope }))
    })
  })
}

export function inspectConfig(
  projectPath: string | null,
  userSettingsPath: string = claudeConfig().settings
): ConfigInspection {
  if (projectPath !== null) {
    if (!isPathAllowed(projectPath)) return { ok: false, reason: 'needs-access' }
    if (allowedStatSync(projectPath)?.isDirectory() !== true)
      return { ok: false, reason: 'missing' }
  }
  const { sources, ungrantedRoot } = readSources(projectPath, userSettingsPath)
  const collected = collect(sources)
  const modelDefinitions = collected
    .filter((row) => row.rule?.merge.kind === 'per-model')
    .flatMap((row) => row.definitions)
  const settings: ConfigSetting[] = collected
    .slice(0, MAX_ROWS)
    .map((row) => ({
      key: row.key,
      result: resolve(row, sources, modelDefinitions.length > 1),
      definitions: row.definitions.map(({ path, scope, display, notes }) => ({
        path,
        scope,
        display,
        notes
      }))
    }))
    .sort((a, b) => a.key.localeCompare(b.key))
  const rules = permissionInputs(sources)
  const report: ConfigReport = {
    projectPath,
    sources: sources.map(({ scope, path, status }) => ({ scope, path, status })),
    ungrantedRoot,
    complete:
      sources.every((source) => source.status === 'read' || source.status === 'missing') &&
      collected.length <= MAX_ROWS &&
      rules.length <= MAX_ROWS,
    settings,
    permissions: permissionRows(rules.slice(0, MAX_ROWS))
  }
  return { ok: true, report }
}

// The window names a path, so main opens only a file the project's settings really come from.
export function revealableConfigSource(
  projectPath: string | null,
  path: string,
  userSettingsPath: string = claudeConfig().settings
): string | null {
  const inspection = inspectConfig(projectPath, userSettingsPath)
  if (!inspection.ok) return null
  const source = inspection.report.sources.find((candidate) => candidate.path === path)
  return source && source.status !== 'missing' && isPathAllowed(path) ? path : null
}

function copyableDisplay(display: SettingDisplay | undefined): string | null {
  switch (display?.kind) {
    case 'value':
      return display.text
    case 'list':
      return display.items.join('\n')
    case 'names':
      return display.names.join('\n')
    default:
      return null
  }
}

// Reads the report again instead of taking text from the window, so only redacted text from the
// project's own settings can reach the clipboard.
export function copyableConfigText(
  projectPath: string | null,
  target: ConfigCopyTarget,
  userSettingsPath: string = claudeConfig().settings
): string | null {
  const inspection = inspectConfig(projectPath, userSettingsPath)
  if (!inspection.ok) return null
  const { settings, permissions } = inspection.report
  if (target.kind === 'rule')
    return (
      permissions.find(
        ({ list, path, rule }) =>
          list === target.list && path === target.path && rule === target.rule
      )?.rule ?? null
    )
  const definitions = settings.find(({ key }) => key === target.key)?.definitions
  return copyableDisplay(definitions?.find(({ path }) => path === target.path)?.display)
}
