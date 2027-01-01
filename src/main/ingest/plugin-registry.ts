import type Database from 'better-sqlite3'
import { assertConfigRootAvailable } from '../config-root'
import type { ScanIssue, ScanTaskResult } from '../../shared/ipc'
import { dirname, join } from 'path'
import { isLoadedSyncBucket, signedInSyncBucket } from './sync-buckets'
import { writeAgents } from '../db/agents'
import { writeSkillScan, writeSkillScanAuthoritative, type SkillScanRow } from '../db/queries'
import {
  claudeConfig,
  allowedReadFileSync,
  readAllowedFile,
  isPathAllowed,
  readAllowedDirectory
} from '../permissions'
import { SYNCED_PLUGIN_MARKETPLACE, type ReadStatus } from '../../shared/resource'
import { isRecord, readJson, readPluginEnablement } from './claude-settings'
import {
  resolvePluginComponents,
  type MarketplaceEntryRef,
  type PluginComponentsRead
} from './plugin-components'
import { readStatusOf } from './read-status'
import { parseSkillDirectory } from './skill-parser'
import { isSemanticVersion } from '../../shared/version'
import { isHiddenProject } from '../../shared/project-path'
import { createMissingProjectCheck } from './project-discovery'
import { createGitRepos, type GitRepos } from './git-repos'

interface PluginInstallEntry {
  scope?: unknown
  installPath?: unknown
  projectPath?: unknown
  version?: unknown
  installedAt?: unknown
  lastUpdated?: unknown
  gitCommitSha?: unknown
}

export interface MarketplaceEntry {
  source?: { repo?: unknown; url?: unknown }
  installLocation?: unknown
}

interface MarketplacePluginManifestEntry {
  name?: unknown
  version?: unknown
  source?: unknown
}

const GITHUB_REPOSITORY_URL =
  /^(?:https:\/\/(?:[^/@]*@)?(?:www\.)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i

// `marketplace add owner/repo` records `repo`; adding the same repository by its address records
// only a git `url`, which can hold a token, so nothing but `owner/repo` is kept from it.
function marketplaceRepository(source: MarketplaceEntry['source']): string | null {
  if (typeof source?.repo === 'string') return source.repo
  if (typeof source?.url !== 'string') return null
  return GITHUB_REPOSITORY_URL.exec(source.url)?.[1] ?? null
}

function shortCommitSha(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const sha = value.trim().toLowerCase()
  return /^[0-9a-f]{12,}$/.test(sha) ? sha.slice(0, 12) : null
}

function getMarketplaceHeadSha(installLocation: string): string | null {
  const gcsShaBytes = allowedReadFileSync(join(installLocation, '.gcs-sha'))
  if (gcsShaBytes) {
    const sha = gcsShaBytes.toString('utf8').trim().toLowerCase()
    if (/^[0-9a-f]{12,}$/.test(sha)) {
      return sha.slice(0, 12)
    }
  }

  const gitHeadBytes = allowedReadFileSync(join(installLocation, '.git', 'HEAD'))
  if (gitHeadBytes) {
    const headContent = gitHeadBytes.toString('utf8').trim()
    if (headContent.startsWith('ref: ')) {
      const refRel = headContent.slice(5).trim()
      const refBytes = allowedReadFileSync(join(installLocation, '.git', refRel))
      if (refBytes) {
        const refSha = refBytes.toString('utf8').trim().toLowerCase()
        if (/^[0-9a-f]{12,}$/.test(refSha)) {
          return refSha.slice(0, 12)
        }
      }
      const packedBytes = allowedReadFileSync(join(installLocation, '.git', 'packed-refs'))
      if (packedBytes) {
        const packed = packedBytes.toString('utf8')
        for (const line of packed.split('\n')) {
          const trimmed = line.trim()
          if (trimmed.endsWith(' ' + refRel)) {
            const sha = trimmed.split(' ')[0].trim().toLowerCase()
            if (/^[0-9a-f]{12,}$/.test(sha)) {
              return sha.slice(0, 12)
            }
          }
        }
      }
    } else if (/^[0-9a-f]{12,}$/.test(headContent.toLowerCase())) {
      return headContent.toLowerCase().slice(0, 12)
    }
  }

  return null
}

interface MarketplaceManifest {
  path: string
  plugins: unknown[]
}

// A marketplace's file that exists but couldn't be read.
export interface UnreadManifest {
  unreadPath: string
  status: ReadStatus
}
export const isUnreadManifest = (found: object | null): found is UnreadManifest =>
  found !== null && 'unreadPath' in found

// Unread only when no copy could be read and one exists but couldn't be.
function readMarketplaceManifest(
  installLocation: string
): MarketplaceManifest | UnreadManifest | null {
  let unread: UnreadManifest | null = null
  for (const path of [
    join(installLocation, '.claude-plugin', 'marketplace.json'),
    join(installLocation, 'marketplace.json')
  ]) {
    const manifest = readJson(path)
    if (manifest.status === 'ok')
      return isRecord(manifest.value) && Array.isArray(manifest.value.plugins)
        ? { path, plugins: manifest.value.plugins }
        : null
    if (manifest.status === 'unavailable')
      unread ??= { unreadPath: path, status: readStatusOf(path, manifest) }
  }
  return unread
}

function resolveMarketplaceAvailableVersion(
  marketplaceInstallLocation: string,
  entryRaw: Record<string, unknown>
): string | null {
  const entry = entryRaw as MarketplacePluginManifestEntry

  // 1. Direct version in marketplace manifest
  if (typeof entry.version === 'string' && entry.version.trim().length > 0) {
    return entry.version.trim()
  }

  // 2. Local source path in marketplace
  if (typeof entry.source === 'string') {
    const p1 = readJson(
      join(marketplaceInstallLocation, entry.source, '.claude-plugin', 'plugin.json')
    )
    if (p1.status === 'ok' && isRecord(p1.value) && typeof p1.value.version === 'string') {
      return p1.value.version.trim()
    }
    const p2 = readJson(join(marketplaceInstallLocation, entry.source, 'plugin.json'))
    if (p2.status === 'ok' && isRecord(p2.value) && typeof p2.value.version === 'string') {
      return p2.value.version.trim()
    }

    return getMarketplaceHeadSha(marketplaceInstallLocation)
  }

  // 3. Object source (git-subdir, url, etc.)
  if (isRecord(entry.source)) {
    const src = entry.source as Record<string, unknown>
    const sha = shortCommitSha(src.sha)
    if (sha) return sha
    if (typeof src.ref === 'string' && isSemanticVersion(src.ref)) return src.ref.trim()
  }

  return null
}

// One normalized install from installed_plugins.json, with its enablement already resolved
// against its own scope. Built for every entry of a plugin key before any of them is written,
// because a skill row's disabled state depends on all of them (see runScan below).
interface NormalizedInstall {
  scope: 'user' | 'project' | 'local'
  installPath: string
  projectPath: string
  version: string
  installedAt: string | null
  lastUpdated: string | null
  gitCommitSha: string | null
  disabledReason: string | null
  availableVersion: string | null
}

// Mirrors the table's primary key, which install_path alone cannot: Claude Code's cache path is
// version-addressed, so one plugin at one version installed for two scopes — or for two
// different projects — reports a single installPath for every one of those installs.
function registryKey(
  name: string,
  marketplace: string,
  scope: string,
  installPath: string,
  projectPath: string
): string {
  return JSON.stringify([name, marketplace, scope, installPath, projectPath])
}

function splitPluginKey(key: string): { name: string; marketplace: string } {
  const atIndex = key.lastIndexOf('@')
  return { name: key.slice(0, atIndex), marketplace: key.slice(atIndex + 1) }
}

function buildPluginSkillRow(
  dirPath: string,
  fallbackNameOverride: string | undefined,
  name: string,
  marketplace: string,
  hookEvents: string | null,
  skillDisabledReason: string | null,
  contents: Buffer
): SkillScanRow {
  const parsed = parseSkillDirectory(dirPath, fallbackNameOverride, contents)
  return {
    // Claude Code invokes and records a plugin skill under this namespaced form
    // (e.g. `impeccable:impeccable`), never the bare SKILL.md name — skill_invocations
    // joins on this text with no FK (docs/data-model.md), so a bare name here silently
    // orphans every invocation of every plugin skill from its usage stats.
    name: `${name}:${parsed.name}`,
    source_path: dirPath,
    plugin_name: `${name}@${marketplace}`,
    description: parsed.description,
    est_listing_tokens: parsed.est_listing_tokens,
    est_body_tokens: parsed.est_body_tokens,
    license: parsed.license,
    metadata_json: parsed.metadata_json,
    created_at: null,
    modified_at: null,
    hook_events: hookEvents,
    disabled_reason: skillDisabledReason,
    // Frontmatter only — plugin skills already ignore skillOverrides (see
    // docs/skill-scanner.md), and their rows have no project_root to scope it.
    model_invocable: parsed.disableModelInvocation ? 0 : 1
  }
}

// claude.ai syncs Cowork plugins into plugins/synced/<bucket>/<plugin>~g<n>/ (a folder per
// account), outside installed_plugins.json. Claude Code calls their skills `<plugin>:<skill>`;
// they are read-only and `claude plugin` doesn't manage them, so they get skill rows but no
// registry row (docs/skill-scanner.md).
const SYNCED_PLUGIN_GENERATION_SEPARATOR = '~'

interface SyncedPluginSkills {
  rows: SkillScanRow[]
  roots: string[]
  complete: boolean
}

function readSyncedPluginSkills(pluginsDir: string): SyncedPluginSkills {
  const result: SyncedPluginSkills = { rows: [], roots: [], complete: true }
  const signedInBucket = signedInSyncBucket()
  const syncedDir = join(pluginsDir, 'synced')
  const buckets = readAllowedDirectory(syncedDir)
  if (buckets.status === 'unavailable') result.complete = false
  for (const bucketName of buckets.entries) {
    if (bucketName.startsWith('.') || !isLoadedSyncBucket(bucketName, signedInBucket)) continue
    const bucketDir = join(syncedDir, bucketName)
    const plugins = readAllowedDirectory(bucketDir)
    if (plugins.status === 'unavailable') result.complete = false
    for (const pluginEntry of plugins.entries) {
      if (pluginEntry.startsWith('.')) continue
      // A manifest or `.meta.json` file reads as a missing skills folder and is skipped.
      const skillsDir = join(bucketDir, pluginEntry, 'skills')
      const skills = readAllowedDirectory(skillsDir)
      if (skills.status === 'unavailable') result.complete = false
      if (skills.status !== 'ok') continue
      const pluginName = pluginEntry.split(SYNCED_PLUGIN_GENERATION_SEPARATOR)[0]
      let containerComplete = true
      for (const skillEntry of skills.entries) {
        const dirPath = join(skillsDir, skillEntry)
        const read = readAllowedFile(join(dirPath, 'SKILL.md'))
        if (read.status === 'missing') continue
        if (read.status !== 'ok' || read.contents === null) {
          containerComplete = false
          continue
        }
        result.rows.push(
          buildPluginSkillRow(
            dirPath,
            undefined,
            pluginName,
            SYNCED_PLUGIN_MARKETPLACE,
            null,
            null,
            read.contents
          )
        )
      }
      if (containerComplete) result.roots.push(skillsDir)
      else result.complete = false
    }
  }
  return result
}

type MarketplaceLookup = (
  marketplace: string,
  name: string
) => { location: string; entry: MarketplaceEntryRef } | UnreadManifest | null

// One read per marketplace, shared by every plugin it lists. An ungranted location is null,
// not unavailable: it was never readable, so there's no cached answer to protect.
export function createMarketplaceLookup(
  marketplaces: Record<string, MarketplaceEntry>
): MarketplaceLookup {
  const manifests = new Map<string, MarketplaceManifest | UnreadManifest | null>()
  return (marketplace, name) => {
    const config = marketplaces[marketplace]
    const location = typeof config?.installLocation === 'string' ? config.installLocation : null
    if (!location || !isPathAllowed(location)) return null
    if (!manifests.has(marketplace)) manifests.set(marketplace, readMarketplaceManifest(location))
    const manifest = manifests.get(marketplace)!
    if (manifest === null || isUnreadManifest(manifest)) return manifest
    const value = manifest.plugins.find((p) => isRecord(p) && p.name === name)
    return isRecord(value) ? { location, entry: { value, path: manifest.path } } : null
  }
}

export function scanPluginRegistry(
  db: Database.Database,
  pluginsDir: string = claudeConfig().plugins,
  userSettingsPath?: string,
  repos: GitRepos = createGitRepos({ locations: [], claudeCodeFolders: [] }),
  // Filled with `${installPath}\0${server}` -> endpoint key for the MCP scan later in this Scan.
  mcpEndpoints: Map<string, string> = new Map(),
  hiddenProjects: readonly string[] = []
): ScanTaskResult {
  assertConfigRootAvailable()
  const pluginsDirectory = readAllowedDirectory(pluginsDir)
  if (pluginsDirectory.status === 'unavailable') return { status: 'partial' }

  // One resolution per distinct project root (plus '' for user scope) rather than per install —
  // a project with several plugins would otherwise re-read the same two settings files each time.
  const enablementCache = new Map<string, Set<string>>()
  const unknownProjects = new Set<string>()
  // Claude Code never removes a pruned worktree's installs from installed_plugins.json.
  const isMissingFolder = createMissingProjectCheck()
  const isMissingProject = (path: string): boolean => repos.isPrunedWorktree(path, isMissingFolder)
  const missingProjects = new Map<string, boolean>()
  const issues = new Map<string, ScanIssue>()
  function disabledPluginsFor(projectPath: string): Set<string> {
    const cached = enablementCache.get(projectPath)
    if (cached) return cached

    const enablement = readPluginEnablement(
      projectPath === '' ? undefined : projectPath,
      userSettingsPath
    )
    // An unreadable project root means we genuinely don't know; falling back to the user-scope
    // answer would stamp a state this project never asked for. Report nothing disabled and let
    // listPlugins mark the install's enablement unknown (see queries.ts).
    if (!enablement.known) unknownProjects.add(projectPath)
    for (const issue of enablement.issues) issues.set(`${issue.code}\0${issue.path}`, issue)
    const resolved = enablement.known
      ? enablement.disabled
      : new Set(
          (
            db
              .prepare(
                'SELECT name, marketplace FROM plugin_registry WHERE project_path = ? AND disabled_reason IS NOT NULL'
              )
              .all(projectPath) as { name: string; marketplace: string }[]
          ).map((row) => `${row.name}@${row.marketplace}`)
        )
    enablementCache.set(projectPath, resolved)
    return resolved
  }

  const installed = readJson(join(pluginsDir, 'installed_plugins.json'))
  if (installed.status === 'unavailable' || installed.status === 'invalid')
    return { status: 'partial' }
  if (
    installed.status === 'ok' &&
    (!isRecord(installed.value) || !isRecord(installed.value.plugins))
  )
    return { status: 'partial' }

  const marketplaces = readJson(join(pluginsDir, 'known_marketplaces.json'))

  const pluginsMap =
    isRecord(installed.value) && isRecord(installed.value.plugins)
      ? (installed.value.plugins as Record<string, unknown>)
      : {}
  const marketplaceEntries = isRecord(marketplaces.value)
    ? (marketplaces.value as Record<string, MarketplaceEntry>)
    : {}
  const hasMarketplaceSnapshot =
    (marketplaces.status === 'ok' && isRecord(marketplaces.value)) ||
    marketplaces.status === 'missing'

  const upsertRegistry = db.prepare(`
    INSERT INTO plugin_registry
      (name, marketplace, marketplace_repo, installed_version, scope, install_path, last_scanned_at,
       installed_at, last_updated, git_commit_sha, disabled_reason, available_version, project_path)
    VALUES (@name, @marketplace, @marketplace_repo, @installed_version, @scope, @install_path, @last_scanned_at,
       @installed_at, @last_updated, @git_commit_sha, @disabled_reason, @available_version, @project_path)
    ON CONFLICT(name, marketplace, scope, install_path, project_path) DO UPDATE SET
      marketplace_repo = CASE
        WHEN @has_marketplace_snapshot = 1 THEN excluded.marketplace_repo
        ELSE plugin_registry.marketplace_repo
      END,
      installed_version = excluded.installed_version,
      scope = excluded.scope,
      install_path = excluded.install_path,
      last_scanned_at = excluded.last_scanned_at,
      installed_at = excluded.installed_at,
      last_updated = excluded.last_updated,
      git_commit_sha = excluded.git_commit_sha,
      disabled_reason = CASE WHEN @has_enablement_snapshot = 1 THEN excluded.disabled_reason ELSE plugin_registry.disabled_reason END,
      available_version = CASE WHEN @has_marketplace_snapshot = 1 THEN excluded.available_version ELSE plugin_registry.available_version END
  `)

  const getMarketplaceEntry = createMarketplaceLookup(marketplaceEntries)

  const insertComponent = db.prepare(
    `INSERT INTO plugin_components (install_path, kind, name, detail, source_path)
     VALUES (@install_path, @kind, @name, @detail, @source_path)
     -- Two agent files can give one name, and Claude Code loads the plugin all the same.
     ON CONFLICT DO NOTHING`
  )
  const deleteComponents = db.prepare('DELETE FROM plugin_components WHERE install_path = ?')
  const deleteAgents = db.prepare('DELETE FROM agents WHERE install_path = ?')
  const cachedHookEvents = db.prepare(
    "SELECT name FROM plugin_components WHERE install_path = ? AND kind = 'hook'"
  )
  // Installs sharing a path share one component set, so each path resolves once per scan. The
  // result is the plugin's hook_events — the same resolver feeds both (docs/skill-scanner.md).
  const hookEventsByPath = new Map<string, string | null>()
  let componentsComplete = true
  function syncComponents(
    installPath: string,
    marketplaceEntry: ReturnType<typeof getMarketplaceEntry>
  ): string | null {
    if (hookEventsByPath.has(installPath)) return hookEventsByPath.get(installPath)!
    const read: PluginComponentsRead = isUnreadManifest(marketplaceEntry)
      ? { status: 'unavailable', components: [] }
      : resolvePluginComponents(installPath, marketplaceEntry?.entry ?? null)
    let events: string[]
    if (read.status === 'ok') {
      deleteComponents.run(installPath)
      for (const component of read.components)
        insertComponent.run({ install_path: installPath, ...component })
      deleteAgents.run(installPath)
      writeAgents(
        db,
        (read.agents ?? []).map((definition) => ({
          place: {
            scope: 'plugin',
            source_path: definition.sourcePath,
            project_path: null,
            install_path: installPath
          },
          definition
        }))
      )
      for (const [server, endpoint] of read.mcpEndpoints ?? [])
        mcpEndpoints.set(`${installPath}\0${server}`, endpoint)
      events = read.components.filter((c) => c.kind === 'hook').map((c) => c.name)
    } else {
      componentsComplete = false
      events = (cachedHookEvents.all(installPath) as { name: string }[]).map((row) => row.name)
    }
    const hookEvents = events.length > 0 ? JSON.stringify(events.sort()) : null
    hookEventsByPath.set(installPath, hookEvents)
    return hookEvents
  }

  const runScan = db.transaction(() => {
    const seenRegistryKeys = new Set<string>()
    const skillRows: SkillScanRow[] = []
    const readableSkillRoots: string[] = []
    let pluginSkillScanIsAuthoritative = true
    let hasUnreadPlugin = false
    const missPlugin = (): void => {
      pluginSkillScanIsAuthoritative = false
      hasUnreadPlugin = true
    }
    const invalidIdentities = new Set<string>()
    const now = new Date().toISOString()

    for (const [key, entriesRaw] of Object.entries(pluginsMap)) {
      if (
        !Array.isArray(entriesRaw) ||
        entriesRaw.some(
          (entry) =>
            !isRecord(entry) ||
            !['user', 'project', 'local'].includes(entry.scope as string) ||
            typeof entry.installPath !== 'string' ||
            entry.installPath === ''
        )
      ) {
        invalidIdentities.add(key)
        missPlugin()
        continue
      }
      const { name, marketplace } = splitPluginKey(key)
      const repo = marketplaceRepository(marketplaceEntries[marketplace]?.source)
      const marketplaceEntry = getMarketplaceEntry(marketplace, name)
      const availableVersion =
        marketplaceEntry === null || isUnreadManifest(marketplaceEntry)
          ? null
          : resolveMarketplaceAvailableVersion(
              marketplaceEntry.location,
              marketplaceEntry.entry.value
            )

      const entries = Array.isArray(entriesRaw) ? entriesRaw : []
      const installs: NormalizedInstall[] = []
      for (const entryRaw of entries) {
        if (!isRecord(entryRaw)) continue
        const entry = entryRaw as PluginInstallEntry

        const scope = entry.scope
        if (scope !== 'user' && scope !== 'project' && scope !== 'local') continue

        const installPath = typeof entry.installPath === 'string' ? entry.installPath : null
        if (installPath === null) continue

        // A project/local entry written without a projectPath still describes a real, installed
        // plugin — record it without project context rather than dropping it.
        const projectPath =
          scope !== 'user' && typeof entry.projectPath === 'string' ? entry.projectPath : ''

        if (projectPath !== '') {
          let missing = missingProjects.get(projectPath)
          if (missing === undefined) {
            // Hidden by the user (hidden-projects.ts): left out like a pruned worktree's install.
            missing = isHiddenProject(projectPath, hiddenProjects) || isMissingProject(projectPath)
            missingProjects.set(projectPath, missing)
          }
          if (missing) continue
        }

        installs.push({
          scope,
          installPath,
          projectPath,
          version: typeof entry.version === 'string' ? entry.version : 'unknown',
          installedAt: typeof entry.installedAt === 'string' ? entry.installedAt : null,
          lastUpdated: typeof entry.lastUpdated === 'string' ? entry.lastUpdated : null,
          gitCommitSha: typeof entry.gitCommitSha === 'string' ? entry.gitCommitSha : null,
          disabledReason: disabledPluginsFor(projectPath).has(`${name}@${marketplace}`)
            ? 'plugin'
            : null,
          availableVersion
        })
      }

      // Two installs at the same version share one installPath, therefore one set of skills rows,
      // so a skill's disabled state can't follow a single install. It is disabled only when every
      // install of its plugin is — "still loads somewhere" is the honest reading of a split.
      const skillDisabledReason =
        installs.length > 0 && installs.every((install) => install.disabledReason !== null)
          ? 'plugin'
          : null

      for (const install of installs) {
        const { installPath } = install

        upsertRegistry.run({
          name,
          marketplace,
          marketplace_repo: repo,
          installed_version: install.version,
          scope: install.scope,
          install_path: installPath,
          last_scanned_at: now,
          has_marketplace_snapshot: hasMarketplaceSnapshot ? 1 : 0,
          has_enablement_snapshot:
            !unknownProjects.has(install.projectPath) &&
            (install.scope === 'user' || install.projectPath !== '')
              ? 1
              : 0,
          installed_at: install.installedAt,
          last_updated: install.lastUpdated,
          git_commit_sha: install.gitCommitSha,
          disabled_reason: install.disabledReason,
          available_version: install.availableVersion,
          project_path: install.projectPath
        })
        seenRegistryKeys.add(
          registryKey(name, marketplace, install.scope, installPath, install.projectPath)
        )
        if (unknownProjects.has(install.projectPath)) pluginSkillScanIsAuthoritative = false

        // Without this a plugin that runs every turn via a hook, but was never routed through the
        // Skill tool, would look identically dead to one nobody uses.
        const hookEvents = syncComponents(installPath, marketplaceEntry)

        // Two real on-disk shapes for an installed plugin's skill(s) — verified against this
        // machine's actual ~/.claude/plugins/cache, not assumed from a manifest field (a
        // manifest's declared `skills` path doesn't reliably match the installed layout; see
        // docs/skill-scanner.md). Container: `<installPath>/skills/<name>/SKILL.md` (most
        // plugins). Root: `<installPath>/SKILL.md` directly — single-skill plugins like
        // humanizer, whose manifest declares `"skills": ["./"]`. Independent checks: a plugin
        // could in principle have both.
        const skillsDir = join(installPath, 'skills')
        const skillsDirectory = readAllowedDirectory(skillsDir)
        const rootRead = readAllowedFile(join(installPath, 'SKILL.md'))
        const hasRootSkill = rootRead.status === 'ok' && rootRead.contents !== null
        if (rootRead.status !== 'ok' && rootRead.status !== 'missing') missPlugin()

        if (skillsDirectory.status === 'unavailable') {
          missPlugin()
          if (!hasRootSkill) continue
        }

        if (skillsDirectory.status !== 'unavailable') {
          readableSkillRoots.push(skillsDir)
          let containerUnavailable = false

          for (const entryName of skillsDirectory.entries) {
            const dirPath = join(skillsDir, entryName)
            const read = readAllowedFile(join(dirPath, 'SKILL.md'))
            if (read.status === 'missing') continue
            if (read.status !== 'ok' || read.contents === null) {
              missPlugin()
              containerUnavailable = true
              continue
            }

            skillRows.push(
              buildPluginSkillRow(
                dirPath,
                undefined,
                name,
                marketplace,
                hookEvents,
                skillDisabledReason,
                read.contents
              )
            )
          }
          if (containerUnavailable)
            readableSkillRoots.splice(readableSkillRoots.indexOf(skillsDir), 1)
        }

        if (hasRootSkill) {
          // The row's parent dir, matching writeSkillScan's delete predicate
          // (`rootDirSet.has(dirname(path))`) — the version-container dir only ever holds this
          // plugin's own version installs, so this also reconciles a stale row left by a prior
          // version.
          readableSkillRoots.push(dirname(installPath))
          skillRows.push(
            buildPluginSkillRow(
              installPath,
              name,
              name,
              marketplace,
              hookEvents,
              skillDisabledReason,
              rootRead.contents!
            )
          )
        }
      }
    }

    const synced = readSyncedPluginSkills(pluginsDir)
    skillRows.push(...synced.rows)
    readableSkillRoots.push(...synced.roots)
    if (!synced.complete) missPlugin()

    const existingRegistry = db
      .prepare('SELECT name, marketplace, scope, install_path, project_path FROM plugin_registry')
      .all() as {
      name: string
      marketplace: string
      scope: NormalizedInstall['scope']
      install_path: string
      project_path: string
    }[]
    assertConfigRootAvailable()
    const deleteRegistryRow = db.prepare(
      `DELETE FROM plugin_registry
       WHERE name = ? AND marketplace = ? AND scope = ? AND install_path = ? AND project_path = ?`
    )
    for (const row of existingRegistry) {
      if (invalidIdentities.has(`${row.name}@${row.marketplace}`)) continue
      const key = registryKey(
        row.name,
        row.marketplace,
        row.scope,
        row.install_path,
        row.project_path
      )
      if (!seenRegistryKeys.has(key)) {
        deleteRegistryRow.run(
          row.name,
          row.marketplace,
          row.scope,
          row.install_path,
          row.project_path
        )
      }
    }
    db.prepare(
      'DELETE FROM plugin_components WHERE install_path NOT IN (SELECT install_path FROM plugin_registry)'
    ).run()
    // Only a plugin's: with no plugin installed, NULL NOT IN () is true and would match every row.
    db.prepare(
      `DELETE FROM agents WHERE scope = 'plugin'
       AND install_path NOT IN (SELECT install_path FROM plugin_registry)`
    ).run()

    if (pluginSkillScanIsAuthoritative) {
      writeSkillScanAuthoritative(db, 'plugin', skillRows)
    } else if (readableSkillRoots.length > 0) {
      writeSkillScan(db, 'plugin', skillRows, readableSkillRoots)
    }
    assertConfigRootAvailable()
    return {
      status:
        pluginSkillScanIsAuthoritative && hasMarketplaceSnapshot && componentsComplete
          ? ('complete' as const)
          : ('partial' as const),
      ...(issues.size > 0 ? { issues: [...issues.values()] } : {}),
      // A project it couldn't look up is named by an issue. Anything else has no other trace.
      ...(hasUnreadPlugin || !hasMarketplaceSnapshot || !componentsComplete
        ? { unreadFolders: [pluginsDir] }
        : {})
    }
  })

  return runScan()
}
