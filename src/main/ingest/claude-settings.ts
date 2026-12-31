import { join } from 'path'
import {
  claudeConfig,
  allowedStatSync,
  isPathAllowed,
  readAllowedDirectory,
  readAllowedFile
} from '../permissions'
import type { ScanIssue } from '../../shared/ipc'
import { locateLocalSettings, type LocalSettings } from './local-settings'
import { scanIssueForRead } from './read-status'

export type JsonReadStatus = 'ok' | 'missing' | 'unavailable' | 'invalid'

export interface JsonRead {
  status: JsonReadStatus
  value: unknown
  reason?: 'scan_limit'
}

// Shared by every scanner that reads a Claude Code JSON config file — degrades to a status
// rather than throwing, so one missing/malformed file never aborts a whole scan. Distinguishes
// a genuinely absent file ('missing', a definitive fact worth trusting) from one that exists but
// this scan can't read ('unavailable', e.g. a revoked grant — moved here unchanged from
// plugin-registry.ts, whose hasMarketplaceSnapshot logic depends on that distinction).
export function readJson(filePath: string): JsonRead {
  const result = readAllowedFile(filePath)
  if (result.status !== 'ok' || result.contents === null) {
    return {
      status: result.status === 'missing' ? 'missing' : 'unavailable',
      value: null,
      ...(result.status === 'too_large' ? { reason: 'scan_limit' as const } : {})
    }
  }
  try {
    return { status: 'ok', value: JSON.parse(result.contents.toString('utf8')) }
  } catch {
    return { status: 'invalid', value: null }
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export interface PluginEnablement {
  // Plugin keys ('name@marketplace') resolving to `false`.
  disabled: Set<string>
  // false when any required settings snapshot is unavailable or malformed. The partial
  // disabled set must not replace a previously known installation state.
  known: boolean
  // Can hold a repository root that needs access while `known` is true: the project's own files
  // still answer, as they did before Claude Code kept local settings at the root.
  issues: ScanIssue[]
}

function isKnownSettings(snapshot: JsonRead): boolean {
  return (
    snapshot.status === 'missing' ||
    (snapshot.status === 'ok' &&
      isRecord(snapshot.value) &&
      (snapshot.value.enabledPlugins === undefined ||
        (isRecord(snapshot.value.enabledPlugins) &&
          Object.values(snapshot.value.enabledPlugins).every(
            (entry) => typeof entry === 'boolean'
          ))) &&
      (snapshot.value.skillOverrides === undefined || isRecord(snapshot.value.skillOverrides)))
  )
}

function readEnabledPluginsFrom(settings: JsonRead): Map<string, boolean> {
  const enabledPlugins = isRecord(settings.value) ? settings.value.enabledPlugins : null
  if (!isRecord(enabledPlugins)) return new Map()

  return new Map(
    Object.entries(enabledPlugins).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === 'boolean'
    )
  )
}

// Resolves which plugins are switched off, for one install's scope.
//
// With no projectRoot: user scope only — a `user`-scope install is governed by
// ~/.claude/settings.json alone.
//
// With a projectRoot: merges local > project > user, the same precedence and file list
// readSkillOverrides below uses. A `project`/`local` install only ever loads inside that
// project, so its effective state is that project's fully resolved answer.
//
// Permission-denied settings are unavailable; only a confirmed absent file is missing.
export function readPluginEnablement(
  projectRoot?: string,
  userSettingsPath: string = claudeConfig().settings
): PluginEnablement {
  const project = projectRoot === undefined ? null : projectScopeSettings(projectRoot)
  const paths = [userSettingsPath, ...(project?.paths ?? [])]
  const snapshots = paths.map(readJson)
  const issues: ScanIssue[] = []
  let projectIssue: ScanIssue | undefined
  if (projectRoot !== undefined) {
    if (!isPathAllowed(projectRoot)) {
      projectIssue = { code: 'permission_required', path: projectRoot }
    } else if (
      allowedStatSync(projectRoot)?.isDirectory() !== true &&
      readAllowedDirectory(projectRoot).status === 'missing'
    ) {
      projectIssue = { code: 'project_missing', path: projectRoot }
    }
    if (projectIssue) issues.push(projectIssue)
  }
  for (const [index, snapshot] of snapshots.entries()) {
    if (index > 0 && projectIssue) continue
    if (isKnownSettings(snapshot)) continue
    // A file that parsed but isn't shaped like settings has no read problem of its own.
    issues.push(
      scanIssueForRead(paths[index], snapshot) ?? { code: 'settings_invalid', path: paths[index] }
    )
  }
  const known = issues.length === 0
  if (project?.ungrantedRoot && !projectIssue)
    issues.push({ code: 'permission_required', path: project.ungrantedRoot })
  const merged = new Map<string, boolean>()
  for (const snapshot of snapshots) {
    for (const [key, enabled] of readEnabledPluginsFrom(snapshot)) merged.set(key, enabled)
  }

  const disabled = new Set(
    [...merged].filter(([, enabled]) => enabled === false).map(([key]) => key)
  )
  return { disabled, known, issues }
}

function projectScopeSettings(projectRoot: string): LocalSettings {
  const local = locateLocalSettings(projectRoot)
  return { ...local, paths: [join(projectRoot, '.claude', 'settings.json'), ...local.paths] }
}

function readSkillOverridesFrom(settingsPath: string): Map<string, string> {
  const settings = readJson(settingsPath)
  const overrides = isRecord(settings.value) ? settings.value.skillOverrides : null
  if (!isRecord(overrides)) return new Map()

  return new Map(
    Object.entries(overrides).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
}

// Skill name -> skillOverrides state ('on' | 'name-only' | 'user-invocable-only' | 'off').
//
// With no projectRoot: user scope only, for a Global skill — a Global skill's row has no
// project_root to anchor a project-level override to.
//
// With a projectRoot: merges local > project > user, since a Project skill's row is already
// anchored to that root and can genuinely only ever mean that project's own resolved state.
export function readSkillOverrides(
  projectRoot?: string,
  userSettingsPath: string = claudeConfig().settings
): Map<string, string> {
  const merged = readSkillOverridesFrom(userSettingsPath)
  if (!projectRoot) return merged

  for (const scopePath of projectScopeSettings(projectRoot).paths) {
    for (const [name, value] of readSkillOverridesFrom(scopePath)) {
      merged.set(name, value)
    }
  }
  return merged
}
