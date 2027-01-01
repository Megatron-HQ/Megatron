import type Database from 'better-sqlite3'
import { assertConfigRootAvailable } from '../config-root'
import type { ProjectFolder, ScanIssue, ScanTaskResult } from '../../shared/ipc'
import { basename, dirname, join, relative, sep } from 'path'
import { writeSkillScan, type SkillScanRow } from '../db/queries'
import {
  claudeConfig,
  allowedStatSync,
  getGrantedPaths,
  readAllowedFile,
  readAllowedDirectory
} from '../permissions'
import { readPluginEnablement, readSkillOverrides } from './claude-settings'
import { parseSkillDirectory } from './skill-parser'
import {
  discoverProjects,
  createMissingProjectCheck,
  isProjectDiscoveryExcluded,
  type ProjectDiscovery
} from './project-discovery'
import { createGitRepos, type GitRepos } from './git-repos'
import {
  isHiddenProject,
  isWithinProjectPath,
  normalizeProjectPath
} from '../../shared/project-path'
import { isLoadedSyncBucket, signedInSyncBucket } from './sync-buckets'
import { MAX_UNREAD_FOLDERS } from '../../shared/scan-sources'
import { isGrantOffline } from '../folder-existence'

export interface SkillRoot {
  dir: string
  sourceType: 'global' | 'project'
  projectRoot?: string
  discoveryIncomplete?: boolean
}

export function defaultSkillRoots(discovery = discoverProjects()): SkillRoot[] {
  return [{ dir: claudeConfig().skills, sourceType: 'global' }, ...discovery.skillRoots]
}

const SYNCED_DIR_NAME = 'synced'
// claude.ai syncs into one bucket folder per account under synced/, and Claude Code calls those
// skills by this namespace (verified 2026-12-13, Claude Code 2.1.346; docs/skill-scanner.md).
const SYNCED_SKILL_NAMESPACE = 'anthropic-skills'

// A skill directory is `<parentDir>/<entryName>`, real iff it has its own SKILL.md.
// Shared by the top-level walk and the one-level-deeper synced/ walk below.
//
// `overrides` is keyed by the skill's own frontmatter name — not the collision-qualified name
// qualifyCollidingNestedSkillNames rewrites afterward.
// ponytail: a nested project skill that both collides (gets qualified) and is individually
// disabled via /skills would be looked up under the wrong key here. Rare double-edge case;
// upgrade by re-keying overrides after qualification if it ever surfaces for real.
function scanSkillEntry(
  parentDir: string,
  entryName: string,
  projectRoot: string | undefined,
  isSynced: boolean,
  overrides: Map<string, string>,
  onUnavailable: () => void,
  onUnapprovedLink: (link: string, target: string) => void,
  namespace: string | null = null
): SkillScanRow | null {
  const dirPath = join(parentDir, entryName)
  const skillMdPath = join(dirPath, 'SKILL.md')
  const read = readAllowedFile(skillMdPath)
  if (read.status === 'missing') return null
  // A denial isn't transient like an I/O failure, so it must not freeze the root's stale-row
  // cleanup: the skill's cached row drops, the same way it does when a grant is revoked.
  if (read.reason === 'unapproved' && read.target !== undefined) {
    onUnapprovedLink(dirPath, dirname(read.target))
    return null
  }
  if (read.status !== 'ok' || read.contents === null) {
    onUnavailable()
    return null
  }
  const parsed = parseSkillDirectory(dirPath, undefined, read.contents)
  const stats = allowedStatSync(skillMdPath)
  // Overrides are keyed by the name Claude Code calls the skill by, namespace included.
  const name = namespace === null ? parsed.name : `${namespace}:${parsed.name}`
  return {
    name,
    source_path: dirPath,
    plugin_name: null,
    description: parsed.description,
    est_listing_tokens: parsed.est_listing_tokens,
    est_body_tokens: parsed.est_body_tokens,
    project_root: projectRoot ?? null,
    license: parsed.license,
    metadata_json: parsed.metadata_json,
    created_at: stats?.birthtime.toISOString() ?? null,
    modified_at: stats?.mtime.toISOString() ?? null,
    // better-sqlite3 only binds numbers/strings/bigints/buffers/null, not booleans.
    is_synced: isSynced ? 1 : 0,
    disabled_reason: overrides.get(name) === 'off' ? 'override' : null,
    // ponytail: skillOverrides 'name-only' keeps the name and drops the description — a partial
    // exclusion — but is deliberately still counted toward the budget here (model_invocable = 1).
    // Accounting for it would need a separate name-token estimator (docs/skill-scanner.md).
    model_invocable:
      parsed.disableModelInvocation || overrides.get(name) === 'user-invocable-only' ? 0 : 1
  }
}

// Where a project's skill is nested, always with forward slashes: `apps/web` for one in
// apps/web/.claude/skills, and empty at the project's top level.
export function nestedSkillFolder(projectRoot: string, sourcePath: string): string {
  // A skill's own `.claude/skills` dir is dirname(sourcePath); its package dir is one level above
  // that pair.
  const packageDir = dirname(dirname(dirname(sourcePath)))
  return relative(projectRoot, packageDir).split(sep).join('/')
}

// A nested skill whose bare name collides with another skill in the same repo is invoked
// under Claude Code's own directory-qualified name (e.g. `apps/web:deploy`) — confirmed against
// real transcript data (three headless invocations, see docs/skill-scanner.md), not assumed
// from the docs page: a colliding NESTED skill is recorded under the qualified form, while a
// colliding ROOT-level skill of that name stays bare. Two nested skills at different
// subdirectories colliding with no root-level skill at all follow the same mechanism by
// extrapolation from those three cases, not independently re-verified against a real transcript
// (same category of documented-but-unverified extrapolation as transcript-scanner.ts's
// cascade-attribution note).
//
// `skills.name` has to hold whatever string Claude Code would actually record for that skill,
// since skill_invocations joins on that text with no FK (docs/data-model.md) — this isn't
// cosmetic, it's what keeps a nested skill's usage count from merging into an unrelated
// same-named skill elsewhere in the repo.
function qualifyCollidingNestedSkillNames(
  rows: SkillScanRow[],
  preservedPaths: Set<string> = new Set()
): void {
  const rowsByProjectRoot = new Map<string, SkillScanRow[]>()
  for (const row of rows) {
    if (!row.project_root) continue
    const group = rowsByProjectRoot.get(row.project_root) ?? []
    group.push(row)
    rowsByProjectRoot.set(row.project_root, group)
  }

  for (const [projectRoot, group] of rowsByProjectRoot) {
    const countsByName = new Map<string, number>()
    for (const row of group) {
      countsByName.set(row.name, (countsByName.get(row.name) ?? 0) + 1)
    }

    for (const row of group) {
      if (preservedPaths.has(row.source_path)) continue
      if ((countsByName.get(row.name) ?? 0) < 2) continue

      // The top-level `.claude/skills` keeps its bare name even while colliding (confirmed by probe).
      const folder = nestedSkillFolder(projectRoot, row.source_path)
      if (folder === '') continue

      // Always forward-slash, regardless of host OS — this has to match the literal string
      // Claude Code itself records, which is a qualified-name syntax, not a filesystem path.
      row.name = `${folder}:${row.name}`
    }
  }
}

// ponytail: a source_type whose root is dropped from `roots` entirely (e.g. a revoked
// project grant) never gets its rows deleted — writeSkillScan is only called for source
// types with at least one root this pass, so an absent root's rows are simply never
// considered. Add eager cleanup-on-revoke if M3's picker needs it.
export function scanSkills(
  db: Database.Database,
  roots: SkillRoot[] | undefined = undefined,
  userSettingsPath?: string,
  previousProjects: ProjectFolder[] = [],
  repos: GitRepos = createGitRepos({ locations: [], claudeCodeFolders: [] }),
  hiddenProjects: readonly string[] = [],
  sessionFolders: readonly string[] | null = [],
  onStep?: () => void,
  // The walk for projects is the slow part of a Scan, so the agents pass shares this one.
  onDiscovery: (discovery: ProjectDiscovery) => void = () => undefined
): ScanTaskResult {
  assertConfigRootAvailable()
  const discovery =
    roots === undefined
      ? discoverProjects(
          getGrantedPaths(),
          previousProjects,
          undefined,
          repos,
          hiddenProjects,
          sessionFolders,
          onStep
        )
      : undefined
  if (discovery) onDiscovery(discovery)
  roots ??= defaultSkillRoots(discovery)
  let partial = roots.some((root) => root.discoveryIncomplete === true)
  const unavailableProjects = new Set<string>()
  const unreadFolders = new Set(discovery?.unreadFolders)
  // The walk takes an unplugged drive for a deleted folder.
  if (discovery)
    for (const grant of getGrantedPaths())
      if (readAllowedDirectory(grant).status === 'missing' && isGrantOffline(grant)) {
        partial = true
        unreadFolders.add(grant)
      }
  const issues = new Map<string, ScanIssue>()
  const reportUnapprovedLink = (path: string, target: string): void => {
    partial = true
    issues.set(`link_unapproved\0${path}`, { code: 'link_unapproved', path, target })
  }
  const signedInBucket = signedInSyncBucket()
  const rowsBySourceType = new Map<SkillRoot['sourceType'], SkillScanRow[]>()
  const rootDirsBySourceType = new Map<SkillRoot['sourceType'], string[]>()
  // sweepOnly: a root added only so rows left behind by a deleted folder get removed.
  const expandedRoots: (SkillRoot & { sweepOnly?: boolean })[] = [...roots]
  const previous = db
    .prepare(
      "SELECT source_path, source_type, project_root FROM skills WHERE source_type IN ('global', 'project')"
    )
    .all() as {
    source_path: string
    source_type: SkillRoot['sourceType']
    project_root: string | null
  }[]
  // Skill folders inside an ignored folder: dropped below, and never re-added as a sweep root.
  const ignoredSkillRoots = new Set<string>()
  if (discovery) {
    const isMissingProject = createMissingProjectCheck()
    const missingProjects = new Map<string, boolean>()
    const readableProjects = new Map<string, boolean>()
    const skippedProjects = new Set([...discovery.skippedWorktrees, ...discovery.gitDirHolders])
    // A folder inside an ignored one stays when the walk still lists it: a direct grant.
    const listedProjects = new Set(
      discovery.projects.map((project) => normalizeProjectPath(project.path))
    )
    const isIgnoredProject = (path: string): boolean =>
      isHiddenProject(path, discovery.ignoredFolders) &&
      !listedProjects.has(normalizeProjectPath(path))
    // A package without its own checkout is owned by the repository around it, which stays listed.
    const isIgnoredSkillDirectory = (sourcePath: string): boolean =>
      isHiddenProject(sourcePath, discovery.ignoredFolders) &&
      !discovery.projects.some(
        (project) =>
          isHiddenProject(project.path, discovery.ignoredFolders) &&
          isWithinProjectPath(sourcePath, project.path)
      )
    const shouldDiscardProject = (path: string): boolean => {
      let missing = missingProjects.get(path)
      if (missing === undefined) {
        missing =
          skippedProjects.has(path) ||
          isHiddenProject(path, hiddenProjects) ||
          isIgnoredProject(path) ||
          isProjectDiscoveryExcluded(path) ||
          isMissingProject(path)
        missingProjects.set(path, missing)
      }
      return missing
    }
    const isRemovedSkillDirectory = (projectRoot: string, sourcePath: string): boolean => {
      let readable = readableProjects.get(projectRoot)
      if (readable === undefined) {
        readable = readAllowedDirectory(projectRoot).status === 'ok'
        readableProjects.set(projectRoot, readable)
      }
      return readable && readAllowedDirectory(dirname(sourcePath)).status === 'missing'
    }
    const excludedRootDirectories = previous
      .filter(
        (skill) =>
          skill.source_type === 'project' &&
          skill.project_root !== null &&
          (shouldDiscardProject(skill.project_root) ||
            isIgnoredSkillDirectory(skill.source_path) ||
            isRemovedSkillDirectory(skill.project_root, skill.source_path))
      )
      .map((skill) => dirname(skill.source_path))
    for (const skill of previous)
      if (skill.source_type === 'project' && isIgnoredSkillDirectory(skill.source_path))
        ignoredSkillRoots.add(dirname(skill.source_path))
    if (excludedRootDirectories.length > 0) {
      assertConfigRootAvailable()
      writeSkillScan(db, 'project', [], excludedRootDirectories)
    }
  }
  for (const skill of previous) {
    const priorRoot = dirname(skill.source_path)
    if (ignoredSkillRoots.has(priorRoot)) continue
    const covering = roots.find(
      (root) =>
        root.sourceType === skill.source_type &&
        (root.sourceType === 'global'
          ? priorRoot.startsWith(root.dir + sep)
          : root.projectRoot === skill.project_root &&
            root.dir === join(root.projectRoot!, '.claude', 'skills'))
    )
    if (covering && !expandedRoots.some((root) => root.dir === priorRoot)) {
      // The synced walk reads synced/ and its buckets itself, with their sync flag and namespace;
      // walking one again as a plain root rewrote those rows as ordinary skills.
      const [firstSegment = ''] = relative(covering.dir, priorRoot).split(sep)
      expandedRoots.push({
        ...covering,
        dir: priorRoot,
        sweepOnly: firstSegment.toLowerCase() === SYNCED_DIR_NAME
      })
    }
  }

  for (const root of expandedRoots) {
    const markUnavailable = (): void => {
      partial = true
      if (root.projectRoot) unavailableProjects.add(root.projectRoot)
    }
    // A synced folder still on disk is read by the synced walk, unless it is another account's
    // bucket: then, like a deleted folder, it only sweeps the rows it left.
    const ignoredBucket =
      root.sweepOnly === true &&
      basename(dirname(root.dir)).toLowerCase() === SYNCED_DIR_NAME &&
      !isLoadedSyncBucket(basename(root.dir), signedInBucket)
    const directory: ReturnType<typeof readAllowedDirectory> = ignoredBucket
      ? { status: 'missing', entries: [] }
      : readAllowedDirectory(root.dir)
    if (root.sweepOnly === true && directory.status !== 'missing') continue
    if (directory.status === 'unavailable') {
      markUnavailable()
      unreadFolders.add(root.dir)
      continue
    }
    const enablement = readPluginEnablement(root.projectRoot, userSettingsPath)
    if (enablement.issues.length > 0) partial = true
    for (const issue of enablement.issues) issues.set(`${issue.code}\0${issue.path}`, issue)
    if (!enablement.known) {
      markUnavailable()
      continue
    }

    // Read once per root, not once per skill. Global roots (no projectRoot) resolve user scope
    // only; a project root gets the full local > project > user merge — see claude-settings.ts.
    const overrides = readSkillOverrides(root.projectRoot, userSettingsPath)

    const rows = rowsBySourceType.get(root.sourceType) ?? []
    rowsBySourceType.set(root.sourceType, rows)
    const rootDirs = rootDirsBySourceType.get(root.sourceType) ?? []
    rootDirs.push(root.dir)
    rootDirsBySourceType.set(root.sourceType, rootDirs)
    let rootUnavailable = false

    for (const entryName of directory.entries) {
      // `synced/` is a reserved folder name (any capitalization) that Claude Code itself
      // never treats as a skill — it's one extra level holding claude.ai-synced skills.
      // See docs/skill-scanner.md.
      if (entryName.toLowerCase() === SYNCED_DIR_NAME) {
        const syncedDir = join(root.dir, entryName)
        const syncedEntries = readAllowedDirectory(syncedDir)
        if (syncedEntries.status === 'unavailable') {
          markUnavailable()
          continue
        }
        // The stale-row reconciliation below matches on a row's immediate parent dir, so
        // synced/ has to be a root in its own right or a deleted synced skill never gets swept.
        rootDirs.push(syncedDir)
        let syncedUnavailable = false
        for (const syncedEntryName of syncedEntries.entries) {
          // Bucket markers (`.bucket-<id>`) and staging folders hold no skill.
          if (syncedEntryName.startsWith('.')) continue
          const row = scanSkillEntry(
            syncedDir,
            syncedEntryName,
            root.projectRoot,
            true,
            overrides,
            () => {
              syncedUnavailable = true
            },
            reportUnapprovedLink
          )
          if (row) {
            rows.push(row)
            continue
          }
          // No SKILL.md of its own: a claude.ai sync bucket, whose skills sit one level deeper.
          // Another account's bucket stays out, so its rows are swept like a deleted folder's.
          if (!isLoadedSyncBucket(syncedEntryName, signedInBucket)) continue
          const bucketDir = join(syncedDir, syncedEntryName)
          const bucket = readAllowedDirectory(bucketDir)
          if (bucket.status === 'missing') continue
          if (bucket.status === 'unavailable') {
            syncedUnavailable = true
            continue
          }
          rootDirs.push(bucketDir)
          let bucketUnavailable = false
          for (const bucketEntryName of bucket.entries) {
            if (bucketEntryName.startsWith('.')) continue
            const bucketRow = scanSkillEntry(
              bucketDir,
              bucketEntryName,
              root.projectRoot,
              true,
              overrides,
              () => {
                bucketUnavailable = true
              },
              reportUnapprovedLink,
              SYNCED_SKILL_NAMESPACE
            )
            if (bucketRow) rows.push(bucketRow)
          }
          if (bucketUnavailable) {
            markUnavailable()
            unreadFolders.add(bucketDir)
            rootDirs.splice(rootDirs.indexOf(bucketDir), 1)
          }
        }
        if (syncedUnavailable) {
          markUnavailable()
          unreadFolders.add(syncedDir)
          rootDirs.splice(rootDirs.indexOf(syncedDir), 1)
        }
        continue
      }

      const row = scanSkillEntry(
        root.dir,
        entryName,
        root.projectRoot,
        false,
        overrides,
        () => {
          rootUnavailable = true
        },
        reportUnapprovedLink
      )
      if (row) rows.push(row)
    }
    if (rootUnavailable) {
      markUnavailable()
      unreadFolders.add(root.dir)
      rootDirs.splice(rootDirs.indexOf(root.dir), 1)
    }
  }

  for (const [sourceType, rootDirs] of rootDirsBySourceType) {
    assertConfigRootAvailable()
    const rows = rowsBySourceType.get(sourceType) ?? []
    if (sourceType === 'project') {
      const cached = db
        .prepare("SELECT * FROM skills WHERE source_type = 'project'")
        .all() as SkillScanRow[]
      const unseen = cached.filter(
        (row) =>
          expandedRoots.some((root) => root.projectRoot === row.project_root) &&
          !rows.some((fresh) => fresh.source_path === row.source_path) &&
          !rootDirs.includes(dirname(row.source_path))
      )
      const preserved = new Set(unseen.map((row) => row.source_path))
      const qualificationRows = unseen.map((row) => ({
        ...row,
        name: row.name.includes(':') ? row.name.slice(row.name.lastIndexOf(':') + 1) : row.name
      }))
      qualifyCollidingNestedSkillNames([...rows, ...qualificationRows], preserved)
    }
    writeSkillScan(db, sourceType, rows, rootDirs)
  }
  return {
    status: partial ? 'partial' : 'complete',
    ...(issues.size > 0 ? { issues: [...issues.values()] } : {}),
    ...(partial ? { unreadFolders: [...unreadFolders].slice(0, MAX_UNREAD_FOLDERS + 1) } : {}),
    ...(discovery
      ? {
          projects: discovery.projects.map((project) =>
            project.status === 'available' && unavailableProjects.has(project.path)
              ? { ...project, status: 'unavailable' as const }
              : project
          ),
          findings: {
            worktrees: discovery.worktrees,
            canonicalCheckouts: discovery.canonicalCheckouts
          }
        }
      : {})
  }
}
