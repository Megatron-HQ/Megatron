import { homedir } from 'os'
import { isAbsolute, join } from 'path'
import { parseBoundedFrontmatter } from '../../shared/frontmatter'
import {
  SWITCHED_OFF,
  type HookRow,
  type HookScript,
  type HookSource,
  type HookSourceRead,
  type HooksInspection,
  type HookState
} from '../../shared/hook-inspector'
import { isWithinProjectPath, normalizeProjectPath } from '../../shared/project-path'
import type { ReadStatus } from '../../shared/resource'
import { readAgentHooks } from '../ingest/agent-parser'
import { isRecord, readPluginEnablement, readSkillOverrides } from '../ingest/claude-settings'
import { readPluginHookSources, type MarketplaceEntryRef } from '../ingest/plugin-components'
import { isUnreadManifest, type UnreadManifest } from '../ingest/plugin-registry'
import { readStatusOf } from '../ingest/read-status'
import { extractFrontmatterBlock } from '../ingest/skill-parser'
import { nestedSkillFolder } from '../ingest/skills-scanner'
import {
  allowedPathLocationSync,
  allowedStatSync,
  claudeConfig,
  isPathAllowed,
  readAllowedFile
} from '../permissions'
import { readSettingsObject, readSources, type SourceContent } from './config-inspector'
import { parseHooks, type ParsedHook } from './hook-rules'

// Reads every hook that can run in a project, on request (docs/data-model.md, Hooks inspector).
// Nothing is stored, changed or run.

const MAX_HOOKS = 2_000
const HOOKS_KEY = /^\s*["']?hooks["']?\s*:/m
// Anything left that a shell would expand, so the path isn't the one that would run.
const UNRESOLVED = /[$`*?%]/

export interface HookPluginOwner {
  // name@marketplace
  plugin: string
  installPath: string
  // Null for a user-scope install.
  projectPath: string | null
  // A marketplace's file that couldn't be read may declare hooks for this plugin.
  entry: MarketplaceEntryRef | UnreadManifest | null
}

export interface HookSkillOwner {
  skill: string
  folder: string
  plugin: string | null
  projectPath: string | null
}

export interface HookAgentOwner {
  agent: string
  path: string
  // Null for the user's own.
  projectPath: string | null
  // False once the Scan has seen that it declares none, so its file needn't be read again.
  mayHaveHooks: boolean
}

export interface HookOwners {
  plugins: HookPluginOwner[]
  skills: HookSkillOwner[]
  // All of them, since one without hooks can still replace another.
  agents: HookAgentOwner[]
}

interface HookFile {
  source: HookSource
  status: ReadStatus
  hooks: ParsedHook[]
  pluginRoot: string | null
  // A skill's name in `skillOverrides`.
  overrideName: string | null
}

function hookFile(
  source: HookSource,
  status: ReadStatus,
  events: unknown,
  { pluginRoot = null, overrideName = null }: Partial<HookFile> = {}
): HookFile {
  const isMisshapen = status === 'read' && events !== undefined && !isRecord(events)
  return {
    source,
    status: isMisshapen ? 'invalid' : status,
    hooks: parseHooks(events, source.kind === 'skill'),
    pluginRoot,
    overrideName
  }
}

function pluginFiles({ plugin, installPath, entry: found }: HookPluginOwner): HookFile[] {
  const unreadEntry = isUnreadManifest(found) ? found : null
  const entry = isUnreadManifest(found) ? null : found
  const owner = { pluginRoot: installPath }
  const { manifestPath, manifest, sources } = readPluginHookSources(installPath, entry)
  const manifestStatus = readStatusOf(manifestPath, manifest)
  const files = sources.flatMap(({ path, inline, declared }) => {
    const source: HookSource = { kind: 'plugin', plugin, path }
    if (inline) return [hookFile(source, 'read', inline, owner)]
    const { status, settings } = readSettingsObject(path)
    if (status === 'missing' && !declared) return []
    // Claude Code refuses a hooks file without the wrapper, so a bare event map runs nothing.
    return [hookFile(source, status, settings.hooks ?? null, owner)]
  })
  const unread = (path: string, status: ReadStatus): HookFile =>
    hookFile({ kind: 'plugin', plugin, path }, status, undefined)
  return [
    ...(unreadEntry === null ? [] : [unread(unreadEntry.unreadPath, unreadEntry.status)]),
    ...(isUnread({ status: manifestStatus }) ? [unread(manifestPath, manifestStatus)] : []),
    ...files
  ]
}

// The Scan puts a nested skill's folder before a name that another skill in the project has.
// Settings use the name from its frontmatter.
function overrideNameOf({ skill, folder, projectPath }: HookSkillOwner): string {
  const nested = projectPath === null ? '' : nestedSkillFolder(projectPath, folder)
  return nested !== '' && skill.startsWith(`${nested}:`) ? skill.slice(nested.length + 1) : skill
}

function skillFile(skillOwner: HookSkillOwner): HookFile[] {
  const { skill, folder, plugin } = skillOwner
  const owner = { overrideName: overrideNameOf(skillOwner) }
  const path = join(folder, 'SKILL.md')
  const source: HookSource = { kind: 'skill', skill, plugin, path }
  const read = readAllowedFile(path)
  const status = readStatusOf(path, read)
  if (status === 'missing') return []
  if (status !== 'read' || read.contents === null)
    return [hookFile(source, status, undefined, owner)]
  const block = extractFrontmatterBlock(read.contents.toString('utf8'))
  if (block === null || !block.includes('hooks')) return []
  try {
    const frontmatter = parseBoundedFrontmatter(block)
    return isRecord(frontmatter) && frontmatter.hooks !== undefined
      ? [hookFile(source, 'read', frontmatter.hooks, owner)]
      : []
  } catch {
    // Broken frontmatter without a hooks key is the skill linter's finding, not a hook's.
    return HOOKS_KEY.test(block) ? [hookFile(source, 'invalid', undefined, owner)] : []
  }
}

function agentFile({ agent, path }: HookAgentOwner): HookFile[] {
  const source: HookSource = { kind: 'agent', agent, path }
  const read = readAllowedFile(path)
  const status = readStatusOf(path, read)
  if (status === 'missing') return []
  if (status !== 'read' || read.contents === null) return [hookFile(source, status, undefined)]
  const content = read.contents.toString('utf8')
  const { readable, hooks } = readAgentHooks(content)
  // `hooks:` with nothing after it declares none.
  if (readable)
    return hooks === undefined || hooks === null ? [] : [hookFile(source, 'read', hooks)]
  // Settings that can't be read are Overview's finding about the agent, unless hooks are in them.
  return HOOKS_KEY.test(extractFrontmatterBlock(content) ?? '')
    ? [hookFile(source, 'invalid', undefined)]
    : []
}

// A project's agent is used instead of the user's one with the same name. One in a package's own
// folder is too, but only by sessions started there, so the user's still counts for the project.
function agentsInUse(agents: HookAgentOwner[]): HookAgentOwner[] {
  const replaced = new Set(
    agents
      .filter(
        ({ path, projectPath }) =>
          projectPath !== null && isWithinProjectPath(path, join(projectPath, '.claude', 'agents'))
      )
      .map(({ agent }) => agent)
  )
  return agents.filter(({ agent, projectPath }) => projectPath !== null || !replaced.has(agent))
}

const isUnread = ({ status }: { status: ReadStatus }): boolean =>
  status !== 'read' && status !== 'missing'

// The value left after settings precedence, or 'unknown' when an unread file could outrank it.
function hooksSwitch(sources: SourceContent[]): { off: boolean | 'unknown'; path: string | null } {
  for (const source of sources) {
    if (isUnread(source)) return { off: 'unknown', path: null }
    const value = source.settings.disableAllHooks
    if (typeof value === 'boolean') return { off: value, path: value ? source.path : null }
  }
  return { off: false, path: null }
}

function scriptState(
  scriptPath: string | null,
  projectPath: string | null,
  pluginRoot: string | null
): HookScript | null {
  if (scriptPath === null) return null
  const folders: [RegExp, string | null][] = [
    [/\$(?:\{CLAUDE_PROJECT_DIR\}|CLAUDE_PROJECT_DIR\b)/g, projectPath],
    [/\$(?:\{CLAUDE_PLUGIN_ROOT\}|CLAUDE_PLUGIN_ROOT\b)/g, pluginRoot],
    [/^~(?=[\\/])/, homedir()]
  ]
  const path = folders.reduce(
    (text, [placeholder, folder]) =>
      folder === null ? text : text.replace(placeholder, () => folder),
    scriptPath
  )
  if (UNRESOLVED.test(path) || !isAbsolute(path) || !isPathAllowed(path)) return 'not-checked'
  if (allowedStatSync(path) !== null) return 'found'
  // Null for a link that leads outside the approved folders, which says nothing about the file.
  return allowedPathLocationSync(path) === null ? 'not-checked' : 'missing'
}

// Claude Code runs one handler found in several settings files once. A plugin's or skill's copy
// runs as well as the settings one.
function copiedIdentities(files: HookFile[]): Set<string> {
  const paths = new Map<string, Set<string>>()
  for (const { source, hooks } of files) {
    if (source.kind !== 'settings') continue
    for (const { identity } of hooks)
      if (identity !== null)
        paths.set(identity, (paths.get(identity) ?? new Set()).add(source.path))
  }
  return new Set([...paths].filter(([, found]) => found.size > 1).map(([identity]) => identity))
}

export function inspectHooks(
  projectPath: string | null,
  owners: HookOwners,
  userSettingsPath: string = claudeConfig().settings
): HooksInspection {
  if (projectPath !== null) {
    if (!isPathAllowed(projectPath)) return { ok: false, reason: 'needs-access' }
    if (allowedStatSync(projectPath)?.isDirectory() !== true)
      return { ok: false, reason: 'missing' }
  }
  const { sources } = readSources(projectPath, userSettingsPath)
  const enablement = readPluginEnablement(projectPath ?? undefined, userSettingsPath)
  const overrides = readSkillOverrides(projectPath ?? undefined, userSettingsPath)
  const { off, path: turnedOffBy } = hooksSwitch(sources)
  const isSettingsUnread = sources.some(isUnread)
  const mayLimitHttp =
    isSettingsUnread || sources.some(({ settings }) => settings.allowedHttpHookUrls !== undefined)

  const projectKey = projectPath === null ? null : normalizeProjectPath(projectPath)
  const loadsHere = (owner: { projectPath: string | null }): boolean =>
    owner.projectPath === null ||
    (projectKey !== null && normalizeProjectPath(owner.projectPath) === projectKey)
  // Installs for two scopes can share one folder, which loads once.
  const plugins = new Map(
    owners.plugins
      .filter(loadsHere)
      .map((owner) => [`${owner.plugin}\0${owner.installPath}`, owner])
  )
  const files: HookFile[] = [
    ...sources.map(({ scope, path, status, settings }) =>
      hookFile({ kind: 'settings', scope, path }, status, settings.hooks)
    ),
    ...[...plugins.values()].flatMap(pluginFiles),
    ...owners.skills.filter(loadsHere).flatMap(skillFile),
    ...agentsInUse(owners.agents.filter(loadsHere))
      .filter(({ mayHaveHooks }) => mayHaveHooks)
      .flatMap(agentFile)
  ]

  const stateOf = ({ source, overrideName }: HookFile, hook: ParsedHook | null): HookState => {
    if (off === true) return 'hooks-off'
    const plugin = 'plugin' in source ? source.plugin : null
    if (plugin !== null && enablement.known && enablement.disabled.has(plugin)) return 'plugin-off'
    const isOwnSkill = source.kind === 'skill' && plugin === null
    if (isOwnSkill && !isSettingsUnread && overrides.get(overrideName ?? source.skill) === 'off')
      return 'skill-off'
    if (off === 'unknown') return 'unknown'
    if (plugin !== null && !enablement.known) return 'unknown'
    if (isOwnSkill && isSettingsUnread) return 'unknown'
    if (hook?.target.type === 'http' && mayLimitHttp) return 'unknown'
    if (source.kind === 'agent') return 'with-agent'
    return source.kind === 'skill' ? 'after-skill' : 'active'
  }

  const copied = copiedIdentities(files)
  const found = files.flatMap((file) => file.hooks.map((hook) => ({ file, hook })))
  const hooks = found.slice(0, MAX_HOOKS).map(({ file, hook }): HookRow => {
    const { identity, scriptPath, problems, ...shown } = hook
    const script = scriptState(scriptPath, projectPath, file.pluginRoot)
    const isCopied = file.source.kind === 'settings' && identity !== null && copied.has(identity)
    return {
      ...shown,
      source: file.source,
      state: stateOf(file, hook),
      script,
      problems: [
        ...problems,
        ...(script === 'missing' ? [{ code: 'script-missing' as const, field: null }] : []),
        ...(isCopied ? [{ code: 'runs-once-with-copy' as const, field: null }] : [])
      ]
    }
  })
  const unread: HookSourceRead[] = files
    .filter(({ source, status }) =>
      source.kind === 'settings' ? isUnread({ status }) : status !== 'read'
    )
    .map((file) => ({
      source: file.source,
      status: file.status,
      state: stateOf(file, null)
    }))
  return {
    ok: true,
    report: {
      projectPath,
      hooks,
      unread,
      turnedOffBy,
      complete:
        !unread.some((read) => isUnread(read) && !SWITCHED_OFF.includes(read.state)) &&
        found.length <= MAX_HOOKS
    }
  }
}

// The window names a path, so main opens only a file the project's hooks really come from.
export function revealableHookSource(
  projectPath: string | null,
  path: string,
  owners: HookOwners,
  userSettingsPath: string = claudeConfig().settings
): string | null {
  const inspection = inspectHooks(projectPath, owners, userSettingsPath)
  if (!inspection.ok) return null
  const { hooks, unread } = inspection.report
  const isSource = [...hooks, ...unread].some(({ source }) => source.path === path)
  return isSource && allowedStatSync(path) !== null ? path : null
}
