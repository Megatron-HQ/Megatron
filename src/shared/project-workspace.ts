import type { ConfigInspection } from './config-inspector'
import type { HealthFinding, HealthGaps } from './health'
import type {
  AgentRow,
  HistoryCoverage,
  McpServerRow,
  PluginRow,
  SkillRow,
  TokenCounts,
  UsageOverview
} from './ipc'
import { primaryUsageProject } from './project-identity'
import { isHiddenProject, isWithinProjectPath, normalizeProjectPath } from './project-path'
import { pluginKey, SYNCED_PLUGIN_MARKETPLACE } from './resource'
import {
  isClaudeAppScratchPath,
  type UsageProjectCatalog,
  type UsageProjectLocation
} from './usage-projects'

// One project's share of what the lists, Overview and Usage already hold, picked out rather than
// worked out again, so the numbers can't disagree (docs/data-model.md, Projects).

export type ProjectState = 'ready' | 'needs-access' | 'missing' | 'unavailable' | 'hidden'

export interface WorkspaceProject {
  id: string
  path: string
  label: string
  state: ProjectState
  isRepository: boolean
  worktrees: { path: string; state: ProjectState }[]
  // Its own id, or the project that counts its usage because the user linked the two.
  usageProjectId: string
}

export interface ProjectInventory {
  skills: Pick<SkillRow, 'source_type' | 'source_path' | 'project_root' | 'plugin_name'>[]
  agents: Pick<AgentRow, 'scope' | 'source_path' | 'project_path' | 'plugin'>[]
  plugins: Pick<PluginRow, 'name' | 'marketplace' | 'installs'>[]
  mcpServers: Pick<McpServerRow, 'kind' | 'scopes' | 'projectPaths' | 'installPaths'>[]
}

type McpServerPlace = ProjectInventory['mcpServers'][number]

export interface ResourceSplit<Row> {
  own: Row[]
  inherited: Row[]
}

export type ProjectResources<Inventory extends ProjectInventory> = {
  // False when the folder is hidden or something in it wasn't read: all that is listed is true, but
  // more may be missing.
  isComplete: boolean
} & { [Kind in keyof ProjectInventory]: ResourceSplit<Inventory[Kind][number]> }

export interface ProjectUsage {
  coverage: HistoryCoverage
  prompts: number
  // Null when none was recorded, which is not the same as zero.
  tokens: TokenCounts | null
  costUsd: number | null
}

// What the settings files say. 'not-set': no file names the plugin.
export type ProjectPluginState = 'on' | 'off' | 'not-set' | 'unknown'

const STATES: Record<UsageProjectLocation['status'], ProjectState> = {
  available: 'ready',
  needs_access: 'needs-access',
  missing: 'missing',
  unavailable: 'unavailable'
}

const isPath = (a: string, b: string): boolean =>
  normalizeProjectPath(a) === normalizeProjectPath(b)

interface OwnerLookup {
  checkoutOf(location: UsageProjectLocation): UsageProjectLocation
  // The id of the project a path belongs to.
  ownerOf(path: string): string | undefined
}

function parentFolder(key: string): string | null {
  const end = key.lastIndexOf('/')
  return key === '/' || end === -1 ? null : key.slice(0, end) || '/'
}

// Unlike Usage it never follows a link the user made, nor the link of a folder inside a repository,
// which Usage points straight at the project that counts it.
function createOwnerLookup(locations: UsageProjectLocation[]): OwnerLookup {
  const byId = new Map(locations.map((entry) => [entry.id, entry]))
  const byPath = new Map(
    locations
      .filter(({ inferredOwner }) => !inferredOwner)
      .map((entry) => [normalizeProjectPath(entry.path), entry])
  )
  const owners = new Map<string, string | undefined>()

  function checkoutOf(location: UsageProjectLocation): UsageProjectLocation {
    const seen = new Set<string>()
    let current = location
    while (current.worktree && current.linkedTo && !seen.has(current.id)) {
      seen.add(current.id)
      const next = byId.get(current.linkedTo)
      if (!next) break
      current = next
    }
    return current
  }

  function findOwner(path: string): string | undefined {
    const key = normalizeProjectPath(path)
    for (let folder: string | null = key; folder !== null; folder = parentFolder(folder)) {
      const entry = byPath.get(folder)
      if (entry && (folder === key || entry.kind === 'repository')) return checkoutOf(entry).id
    }
    return undefined
  }

  return {
    checkoutOf,
    ownerOf(path) {
      if (!owners.has(path)) owners.set(path, findOwner(path))
      return owners.get(path)
    }
  }
}

// A page asks about many projects of one catalog, which can hold thousands of folders.
const lookups = new WeakMap<UsageProjectLocation[], OwnerLookup>()
function ownerLookup({ locations }: UsageProjectCatalog): OwnerLookup {
  const known = lookups.get(locations)
  if (known) return known
  const created = createOwnerLookup(locations)
  lookups.set(locations, created)
  return created
}

// A plain folder owns only what is recorded for that exact folder, so a file of its settings is
// looked up as the folder itself.
const SETTINGS_PLACE = /^(.+)\/(?:\.claude(?:\/.*)?|\.mcp\.json)$/

export function isReadFully(
  { id, path, state, worktrees }: WorkspaceProject,
  catalog: UsageProjectCatalog,
  gaps: HealthGaps
): boolean {
  // Nothing is left to read in a deleted worktree. One in an unread folder may still be there.
  const isUnread = worktrees.some((tree) => tree.state !== 'ready' && tree.state !== 'missing')
  if (gaps.everywhere || state !== 'ready' || isUnread) return false
  const checkouts = [path, ...worktrees.map((tree) => tree.path)]
  const { ownerOf } = ownerLookup(catalog)
  const placeOwner = (place: string): string | undefined => {
    const folder = SETTINGS_PLACE.exec(normalizeProjectPath(place))?.[1]
    return ownerOf(place) ?? (folder === undefined ? undefined : ownerOf(folder))
  }
  // ~/.claude.json sits beside ~/.claude, and the home folder can itself be a project.
  const isShared = (place: string): boolean =>
    catalog.claudeCodeFolders.some(
      (folder) => isWithinProjectPath(place, folder) || isPath(place, `${folder}.json`)
    )
  const hidesFolder = (folder: string): boolean =>
    isShared(folder) ||
    checkouts.some((checkout) => isWithinProjectPath(checkout, folder)) ||
    placeOwner(folder) === id
  // A file of no known project can matter to every one.
  const hidesFile = (file: string): boolean => isShared(file) || (placeOwner(file) ?? id) === id
  return !gaps.folders.some(hidesFolder) && !gaps.files.some(hidesFile)
}

export function listWorkspaceProjects(
  catalog: UsageProjectCatalog,
  hidden: readonly string[]
): WorkspaceProject[] {
  const { locations, projects } = catalog
  const { checkoutOf } = ownerLookup(catalog)
  const labels = new Map(projects.map(({ id, label }) => [id, label]))
  const stateOf = ({ path, status }: UsageProjectLocation): ProjectState =>
    isHiddenProject(path, hidden) ? 'hidden' : STATES[status]
  const worktreesOf = new Map<string, WorkspaceProject['worktrees']>()
  for (const entry of locations) {
    if (!entry.worktree) continue
    const { id } = checkoutOf(entry)
    const worktrees = worktreesOf.get(id) ?? []
    worktrees.push({ path: entry.path, state: stateOf(entry) })
    worktreesOf.set(id, worktrees)
  }
  return locations
    .filter(
      ({ path, worktree, inferredOwner }) =>
        !worktree && !inferredOwner && !isClaudeAppScratchPath(path)
    )
    .map((entry) => ({
      id: entry.id,
      path: entry.path,
      label:
        labels.get(entry.id) ?? (entry.path.split(/[\\/]/).filter(Boolean).at(-1) || entry.path),
      state: stateOf(entry),
      isRepository: entry.kind === 'repository',
      worktrees: worktreesOf.get(entry.id) ?? [],
      usageProjectId: primaryUsageProject(entry, locations).id
    }))
}

type Place = 'own' | 'inherited' | null

function split<Row>(rows: Row[], placeOf: (row: Row) => Place): ResourceSplit<Row> {
  const places = rows.map(placeOf)
  return {
    own: rows.filter((_, index) => places[index] === 'own'),
    inherited: rows.filter((_, index) => places[index] === 'inherited')
  }
}

const isInDeletedWorktree = (path: string, { worktrees }: WorkspaceProject): boolean =>
  worktrees.some((tree) => tree.state === 'missing' && isWithinProjectPath(path, tree.path))

interface PluginCopy {
  folder: string
  place: 'own' | 'inherited'
}

// The copies of a plugin that sessions in the project use. Every version has its own folder, and a
// checkout without an install of its own uses the user's.
function pluginCopies(
  { installs }: ProjectInventory['plugins'][number],
  project: WorkspaceProject,
  isOwn: (path: string | null) => boolean
): PluginCopy[] {
  const { path, state } = project
  const own = installs.filter(
    // Everything about a deleted project is missing, and what it had is still worth showing.
    (install) =>
      isOwn(install.project_path) &&
      (state !== 'ready' ||
        (!install.project_missing && !isInDeletedWorktree(install.project_path!, project)))
  )
  const hasMainInstall = own.some(
    ({ project_path: owner }) => owner !== null && isPath(owner, path)
  )
  const shared = hasMainInstall ? [] : installs.filter(({ scope }) => scope === 'user')
  return [
    ...own.map(({ install_path: folder }): PluginCopy => ({ folder, place: 'own' })),
    ...shared.map(({ install_path: folder }): PluginCopy => ({ folder, place: 'inherited' }))
  ]
}

export function projectResources<Inventory extends ProjectInventory>(
  project: WorkspaceProject,
  catalog: UsageProjectCatalog,
  inventory: Inventory,
  gaps: HealthGaps
): ProjectResources<Inventory> {
  const { ownerOf } = ownerLookup(catalog)
  const isOwn = (path: string | null): boolean => path !== null && ownerOf(path) === project.id
  const copiesOf = new Map(
    inventory.plugins.map((plugin) => [
      pluginKey(plugin.name, plugin.marketplace),
      pluginCopies(plugin, project, isOwn)
    ])
  )
  const placeOf = (copies: PluginCopy[]): Place =>
    (copies.find(({ place }) => place === 'own') ?? copies[0])?.place ?? null
  const ofPluginFile = (plugin: string | null, file: string): Place => {
    if (plugin?.endsWith(`@${SYNCED_PLUGIN_MARKETPLACE}`)) return 'inherited'
    const copies = plugin === null ? undefined : copiesOf.get(plugin)
    return placeOf((copies ?? []).filter(({ folder }) => isWithinProjectPath(file, folder)))
  }
  const copiesAt = new Map<string, PluginCopy[]>()
  for (const copy of [...copiesOf.values()].flat()) {
    const key = normalizeProjectPath(copy.folder)
    copiesAt.set(key, [...(copiesAt.get(key) ?? []), copy])
  }
  const ofServer = ({ kind, scopes, projectPaths, installPaths }: McpServerPlace): Place => {
    if (kind === 'plugin')
      return placeOf(
        installPaths.flatMap((folder) => copiesAt.get(normalizeProjectPath(folder)) ?? [])
      )
    if (projectPaths.some(isOwn)) return 'own'
    return kind === 'connector' || scopes.includes('user') ? 'inherited' : null
  }
  return {
    isComplete: isReadFully(project, catalog, gaps),
    skills: split<Inventory['skills'][number]>(inventory.skills, (skill) =>
      skill.source_type === 'plugin'
        ? ofPluginFile(skill.plugin_name, skill.source_path)
        : skill.source_type === 'global'
          ? 'inherited'
          : isOwn(skill.project_root)
            ? 'own'
            : null
    ),
    agents: split<Inventory['agents'][number]>(inventory.agents, (agent) =>
      agent.scope === 'plugin'
        ? ofPluginFile(agent.plugin, agent.source_path)
        : agent.scope === 'user'
          ? 'inherited'
          : isOwn(agent.project_path)
            ? 'own'
            : null
    ),
    plugins: split<Inventory['plugins'][number]>(inventory.plugins, ({ name, marketplace }) =>
      placeOf(copiesOf.get(pluginKey(name, marketplace)) ?? [])
    ),
    mcpServers: split<Inventory['mcpServers'][number]>(inventory.mcpServers, ofServer)
  }
}

export function projectFindings(
  project: WorkspaceProject,
  catalog: UsageProjectCatalog,
  findings: HealthFinding[]
): HealthFinding[] {
  const { ownerOf } = ownerLookup(catalog)
  return findings.filter(({ projectPaths }) =>
    projectPaths.some((path) => ownerOf(path) === project.id && !isInDeletedWorktree(path, project))
  )
}

// Null when another project counts this one's usage.
export function projectUsage(
  { id, path, usageProjectId }: WorkspaceProject,
  { activity, tokens, cost }: Pick<UsageOverview, 'activity' | 'tokens' | 'cost'>,
  window: 'last24h' | 'last7d' | 'last30d'
): ProjectUsage | null {
  if (usageProjectId !== id) return null
  const prompts = activity[window]
  return {
    coverage: prompts.coverage ?? 'unavailable',
    prompts: prompts.byProject.find(({ project }) => isPath(project, path))?.count ?? 0,
    tokens: tokens[window].byProject.find(({ key }) => isPath(key, path))?.tokens ?? null,
    costUsd: cost?.[window].byProject.find(({ project }) => isPath(project, path))?.costUsd ?? null
  }
}

const PLUGIN_SETTING = 'enabledPlugins.'
// What the settings inspector puts in place of a name that could hold a credential.
const HIDDEN_NAME = '…'

// PluginRow knows only each install's own setting, and a project can turn off a plugin the user
// installed. The settings inspector knows, one project at a time.
export function projectPluginState(
  inspection: ConfigInspection,
  plugin: string
): ProjectPluginState {
  if (!inspection.ok) return 'unknown'
  const { settings, complete } = inspection.report
  const setting = settings.find(({ key }) => key === PLUGIN_SETTING + plugin)
  if (!setting) {
    // A list that isn't written as one has a single row, without any plugin's name.
    const mayBeThere = settings.some(
      ({ key }) => key === PLUGIN_SETTING + HIDDEN_NAME || key === 'enabledPlugins'
    )
    return complete && !mayBeThere ? 'not-set' : 'unknown'
  }
  const { result, definitions } = setting
  if (result.state !== 'in-effect') return 'unknown'
  const display = definitions.find(({ path }) => path === result.from[0])?.display
  if (display?.kind !== 'value') return 'unknown'
  return display.text === 'true' ? 'on' : display.text === 'false' ? 'off' : 'unknown'
}
